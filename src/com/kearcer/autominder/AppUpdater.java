package com.kearcer.autominder;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class AppUpdater {
    public interface ProgressCallback {
        void onProgress(int percent, long downloadedBytes, long totalBytes);
        void onDone(boolean ok, String message);
    }

    private AppUpdater() {}

    public static JSONObject getInstalledVersion(Context context) {
        JSONObject obj = new JSONObject();
        try {
            PackageInfo pi = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            obj.put("versionName", pi.versionName != null ? pi.versionName : "1.0.0");
            //noinspection deprecation
            obj.put("versionCode", pi.versionCode);
            obj.put("packageName", context.getPackageName());
        } catch (Exception e) {
            try {
                obj.put("versionName", "1.2.1");
                obj.put("versionCode", 4);
                obj.put("packageName", context.getPackageName());
            } catch (Exception ignored) {}
        }
        return obj;
    }

    public static JSONObject checkLatestRelease(Context context, String owner, String repo) {
        JSONObject result = new JSONObject();
        try {
            JSONObject local = getInstalledVersion(context);
            int localCode = local.optInt("versionCode", 1);
            String localName = local.optString("versionName", "1.0.0");
            result.put("localVersionName", localName);
            result.put("localVersionCode", localCode);

            String cleanOwner = owner != null ? owner.trim() : "";
            String cleanRepo = repo != null ? repo.trim() : "";
            if (cleanOwner.isEmpty() || cleanRepo.isEmpty()) {
                result.put("ok", false);
                result.put("error", "请先填写 GitHub 用户名和仓库名");
                return result;
            }

            // 1. Try GitHub Releases API (gives full changelog, versionCode, and exact APK size)
            String apiUrl = "https://api.github.com/repos/" + cleanOwner + "/" + cleanRepo + "/releases/latest";
            HttpURLConnection conn = (HttpURLConnection) new URL(apiUrl).openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            conn.setRequestProperty("User-Agent", "AutoMinder-Android/" + localName);

            int status = conn.getResponseCode();
            String body = readStream(status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream());
            conn.disconnect();

            if (status >= 200 && status < 300) {
                return parseApiRelease(result, body, localName, localCode);
            }

            // 2. Fallback when shared VPN IP hits unauthenticated API rate limit (HTTP 403/429):
            //    Use zero-rate-limit HTML 302 redirect on github.com/<owner>/<repo>/releases/latest
            if (status == 403 || status == 429) {
                return checkViaWebRedirect(result, cleanOwner, cleanRepo, localName);
            }

            result.put("ok", false);
            result.put("error", status == 404
                ? "未找到已发布的 Release，请确认仓库为公开且已运行过发版工作流"
                : "GitHub 检查失败 (HTTP " + status + ")");
            return result;
        } catch (Exception e) {
            try {
                result.put("ok", false);
                result.put("error", "检查更新失败：" + e.getMessage());
            } catch (Exception ignored) {}
            return result;
        }
    }

    private static JSONObject parseApiRelease(JSONObject result, String body, String localName, int localCode) throws Exception {
        JSONObject rel = new JSONObject(body);
        String tag = rel.optString("tag_name", "");
        String releaseName = rel.optString("name", tag);
        String notes = rel.optString("body", "");
        String publishedAt = rel.optString("published_at", "");

        String apkBrowserUrl = "";
        long apkSize = 0L;
        String apkName = "";
        JSONArray assets = rel.optJSONArray("assets");
        if (assets != null) {
            for (int i = 0; i < assets.length(); i++) {
                JSONObject asset = assets.optJSONObject(i);
                if (asset == null) continue;
                String name = asset.optString("name", "");
                if (name.toLowerCase().endsWith(".apk")) {
                    apkName = name;
                    apkBrowserUrl = asset.optString("browser_download_url", "");
                    apkSize = asset.optLong("size", 0L);
                    break;
                }
            }
        }

        if (apkBrowserUrl.isEmpty()) {
            result.put("ok", false);
            result.put("error", "最新 Release (" + tag + ") 中未找到 .apk 安装包");
            return result;
        }

        int remoteCode = parseVersionCode(notes);
        String remoteVer = stripV(tag);
        boolean hasUpdate = remoteCode > 0
            ? (remoteCode > localCode)
            : isNewerSemver(remoteVer, localName);

        result.put("ok", true);
        result.put("hasUpdate", hasUpdate);
        result.put("tagName", tag);
        result.put("releaseName", releaseName);
        result.put("remoteVersionName", remoteVer);
        result.put("remoteVersionCode", remoteCode);
        result.put("notes", notes.replaceAll("<!--.*?-->", "").trim());
        result.put("publishedAt", publishedAt);
        result.put("apkName", apkName);
        result.put("apkBrowserUrl", apkBrowserUrl);
        result.put("apkSize", apkSize);
        return result;
    }

    private static JSONObject checkViaWebRedirect(JSONObject result, String owner, String repo, String localName) throws Exception {
        String webUrl = "https://github.com/" + owner + "/" + repo + "/releases/latest";
        HttpURLConnection conn = (HttpURLConnection) new URL(webUrl).openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod("HEAD");
        conn.setConnectTimeout(12000);
        conn.setReadTimeout(12000);
        conn.setRequestProperty("User-Agent", "AutoMinder-Android/" + localName);

        int code = conn.getResponseCode();
        String location = conn.getHeaderField("Location");
        conn.disconnect();

        if ((code == 301 || code == 302 || code == 307 || code == 308) && location != null && location.contains("/releases/tag/")) {
            String tag = location.substring(location.lastIndexOf("/releases/tag/") + "/releases/tag/".length());
            int q = tag.indexOf('?');
            if (q >= 0) tag = tag.substring(0, q);
            String remoteVer = stripV(tag);
            String downloadUrl = "https://github.com/" + owner + "/" + repo + "/releases/download/" + tag + "/auto-minder.apk";

            result.put("ok", true);
            result.put("hasUpdate", isNewerSemver(remoteVer, localName));
            result.put("tagName", tag);
            result.put("releaseName", "Auto Minder " + tag);
            result.put("remoteVersionName", remoteVer);
            result.put("remoteVersionCode", 0);
            result.put("notes", "点击下方按钮即可直接下载最新版本并覆盖安装。");
            result.put("apkName", "auto-minder.apk");
            result.put("apkBrowserUrl", downloadUrl);
            result.put("apkSize", 0L);
            return result;
        }

        result.put("ok", false);
        result.put("error", "检查更新失败（API 限流且网页跳转未找到最新版本）");
        return result;
    }

    public static void downloadAndInstall(
        final Activity activity,
        final String browserUrl,
        final ProgressCallback callback
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!activity.getPackageManager().canRequestPackageInstalls()) {
                activity.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                            intent.setData(Uri.parse("package:" + activity.getPackageName()));
                            activity.startActivity(intent);
                        } catch (Exception ignored) {}
                    }
                });
                callback.onDone(false, "NEED_INSTALL_PERMISSION");
                return;
            }
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                File targetFile = ApkFileProvider.getUpdateApkFile(activity);
                File tmpFile = new File(targetFile.getAbsolutePath() + ".tmp");
                HttpURLConnection conn = null;
                try {
                    conn = openFollowingRedirects(browserUrl != null ? browserUrl.trim() : "");
                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        callback.onDone(false, "下载失败 (HTTP " + status + ")");
                        return;
                    }

                    long total = conn.getContentLengthLong();
                    long downloaded = 0L;
                    long lastEmit = 0L;

                    try (InputStream is = conn.getInputStream();
                         FileOutputStream fos = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[16384];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            downloaded += n;
                            long now = System.currentTimeMillis();
                            if (now - lastEmit >= 160) {
                                lastEmit = now;
                                int pct = total > 0 ? (int) Math.min(99, (downloaded * 100L) / total) : -1;
                                callback.onProgress(pct, downloaded, total);
                            }
                        }
                        fos.getFD().sync();
                    }

                    if (tmpFile.length() < 100000L) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                        callback.onDone(false, "下载的安装包异常偏小，请检查网络后重试");
                        return;
                    }

                    if (targetFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        targetFile.delete();
                    }
                    if (!tmpFile.renameTo(targetFile)) {
                        callback.onDone(false, "写入更新文件失败");
                        return;
                    }

                    callback.onProgress(100, downloaded, total > 0 ? total : downloaded);
                    launchApkInstaller(activity);
                    callback.onDone(true, "OK");
                } catch (Exception e) {
                    if (tmpFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }
                    callback.onDone(false, "下载异常：" + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private static HttpURLConnection openFollowingRedirects(String urlStr) throws Exception {
        String current = urlStr;
        for (int hops = 0; hops < 6; hops++) {
            URL url = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "AutoMinder-Android-Updater/1.2");
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) {
                    throw new Exception("Redirect without Location header");
                }
                current = new URL(url, loc).toString();
                continue;
            }
            return conn;
        }
        throw new Exception("Too many redirects");
    }

    private static void launchApkInstaller(final Activity activity) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Uri uri = ApkFileProvider.getApkUri();
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                activity.startActivity(intent);
            }
        });
    }

    private static String stripV(String tag) {
        if (tag == null) return "";
        return (tag.startsWith("v") || tag.startsWith("V")) ? tag.substring(1) : tag;
    }

    private static boolean isNewerSemver(String remoteVer, String localVer) {
        if (remoteVer == null || remoteVer.isEmpty()) return false;
        if (remoteVer.equals(localVer)) return false;
        try {
            String[] r = remoteVer.split("\\.");
            String[] l = localVer.split("\\.");
            int max = Math.max(r.length, l.length);
            for (int i = 0; i < max; i++) {
                int rv = i < r.length ? Integer.parseInt(r[i].replaceAll("[^0-9]", "")) : 0;
                int lv = i < l.length ? Integer.parseInt(l[i].replaceAll("[^0-9]", "")) : 0;
                if (rv != lv) return rv > lv;
            }
        } catch (Exception ignored) {}
        return !remoteVer.equals(localVer);
    }

    private static int parseVersionCode(String notes) {
        if (notes == null) return 0;
        Matcher m = Pattern.compile("versionCode\\s*[:=]\\s*(\\d+)").matcher(notes);
        if (m.find()) {
            try {
                return Integer.parseInt(m.group(1));
            } catch (Exception ignored) {}
        }
        return 0;
    }

    private static String readStream(InputStream is) {
        if (is == null) return "";
        try (InputStream in = is; ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return new String(baos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }
}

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
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

public final class AppUpdater {
    public interface ProgressCallback {
        void onProgress(int percent, long downloadedBytes, long totalBytes);
        void onDone(boolean ok, String message);
    }

    private static final String PATCH_DIR_NAME = "www_patch";
    private static final String PATCH_META_FILE = "patch-meta.json";

    private AppUpdater() {}

    public static int getNativeVersionCode(Context context) {
        try {
            PackageInfo pi = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            //noinspection deprecation
            return pi.versionCode;
        } catch (Exception e) {
            return 1;
        }
    }

    public static String getNativeVersionName(Context context) {
        try {
            PackageInfo pi = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return pi.versionName != null ? pi.versionName : "1.0.0";
        } catch (Exception e) {
            return "1.0.0";
        }
    }

    public static File getActivePatchDir(Context context) {
        File patchDir = new File(context.getFilesDir(), PATCH_DIR_NAME);
        File metaFile = new File(patchDir, PATCH_META_FILE);
        if (!patchDir.isDirectory() || !metaFile.isFile()) {
            return null;
        }
        try {
            JSONObject meta = new JSONObject(readFileText(metaFile));
            int nativeCode = getNativeVersionCode(context);
            int baseNativeCode = meta.optInt("baseNativeCode", -1);
            int patchCode = meta.optInt("patchCode", -1);
            if (baseNativeCode != nativeCode || patchCode <= nativeCode) {
                // Newer APK was installed or patch is stale -> clean it up automatically
                deleteRecursively(patchDir);
                return null;
            }
            File indexFile = new File(patchDir, "index.html");
            if (!indexFile.isFile() || indexFile.length() < 200) {
                deleteRecursively(patchDir);
                return null;
            }
            return patchDir;
        } catch (Exception e) {
            return null;
        }
    }

    public static JSONObject getActivePatchMeta(Context context) {
        File patchDir = getActivePatchDir(context);
        if (patchDir == null) return null;
        try {
            return new JSONObject(readFileText(new File(patchDir, PATCH_META_FILE)));
        } catch (Exception e) {
            return null;
        }
    }

    public static InputStream openPatchedAssetIfPresent(Context context, String assetPath) {
        if (assetPath == null || !assetPath.startsWith("www/")) {
            return null;
        }
        File patchDir = getActivePatchDir(context);
        if (patchDir == null) {
            return null;
        }
        String rel = assetPath.substring("www/".length());
        if (rel.isEmpty() || rel.contains("..") || rel.startsWith("/")) {
            return null;
        }
        try {
            File target = new File(patchDir, rel);
            String baseCanonical = patchDir.getCanonicalPath();
            String targetCanonical = target.getCanonicalPath();
            if (!targetCanonical.startsWith(baseCanonical + File.separator)) {
                return null;
            }
            if (target.isFile() && target.canRead()) {
                return new FileInputStream(target);
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static boolean clearActivePatch(Context context) {
        File patchDir = new File(context.getFilesDir(), PATCH_DIR_NAME);
        if (!patchDir.exists()) return true;
        return deleteRecursively(patchDir);
    }

    public static JSONObject getInstalledVersion(Context context) {
        JSONObject obj = new JSONObject();
        int nativeCode = getNativeVersionCode(context);
        String nativeName = getNativeVersionName(context);
        JSONObject patchMeta = getActivePatchMeta(context);
        boolean hasPatch = patchMeta != null;
        String effectiveName = hasPatch ? patchMeta.optString("patchVersion", nativeName) : nativeName;
        int effectiveCode = hasPatch ? patchMeta.optInt("patchCode", nativeCode) : nativeCode;
        try {
            obj.put("versionName", effectiveName);
            obj.put("versionCode", effectiveCode);
            obj.put("nativeVersionName", nativeName);
            obj.put("nativeVersionCode", nativeCode);
            obj.put("hasActivePatch", hasPatch);
            obj.put("patchVersion", hasPatch ? effectiveName : "");
            obj.put("patchCode", hasPatch ? effectiveCode : 0);
            obj.put("packageName", context.getPackageName());
        } catch (Exception ignored) {}
        return obj;
    }

    public static JSONObject checkLatestRelease(Context context, String owner, String repo) {
        JSONObject result = new JSONObject();
        try {
            JSONObject local = getInstalledVersion(context);
            int localCode = local.optInt("versionCode", 1);
            String localName = local.optString("versionName", "1.0.0");
            int localNativeCode = local.optInt("nativeVersionCode", localCode);
            boolean hasActivePatch = local.optBoolean("hasActivePatch", false);

            result.put("localVersionName", localName);
            result.put("localVersionCode", localCode);
            result.put("localNativeVersionCode", localNativeCode);
            result.put("hasActivePatch", hasActivePatch);

            String cleanOwner = owner != null ? owner.trim() : "";
            String cleanRepo = repo != null ? repo.trim() : "";
            if (cleanOwner.isEmpty() || cleanRepo.isEmpty()) {
                result.put("ok", false);
                result.put("error", "请先填写 GitHub 用户名和仓库名");
                return result;
            }

            // 1. Primary: Fetch zero-rate-limit update-manifest.json directly from releases/latest/download
            JSONObject manifestResult = tryCheckViaManifest(result, cleanOwner, cleanRepo, localName, localCode, localNativeCode);
            if (manifestResult != null) {
                return manifestResult;
            }

            // 2. Fallback: GitHub Releases API (older releases without update-manifest.json)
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

            // 3. Fallback when shared VPN hits GitHub API rate limit (HTTP 403/429)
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

    private static JSONObject tryCheckViaManifest(
        JSONObject result,
        String owner,
        String repo,
        String localName,
        int localCode,
        int localNativeCode
    ) {
        HttpURLConnection conn = null;
        try {
            String manifestUrl = "https://github.com/" + owner + "/" + repo + "/releases/latest/download/update-manifest.json";
            conn = openFollowingRedirects(manifestUrl);
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                return null;
            }
            String body = readStream(conn.getInputStream());
            if (body == null || body.trim().isEmpty()) {
                return null;
            }
            JSONObject manifest = new JSONObject(body);
            String remoteVer = stripV(manifest.optString("versionName", ""));
            String tag = manifest.optString("tagName", remoteVer.isEmpty() ? "" : "v" + remoteVer);
            int remoteCode = manifest.optInt("versionCode", 0);
            int minNativeCode = manifest.optInt("minNativeCode", 0);
            String patchUrl = manifest.optString("patchUrl", "");
            long patchSize = manifest.optLong("patchSize", 0L);
            String apkUrl = manifest.optString("apkUrl", "");
            long apkSize = manifest.optLong("apkSize", 0L);
            String notes = manifest.optString("notes", "");
            String updateType = manifest.optString("updateType", "full");

            boolean hasUpdate = remoteCode > 0
                ? (remoteCode > localCode)
                : isNewerSemver(remoteVer, localName);

            boolean canUsePatch = !patchUrl.isEmpty() && localNativeCode >= minNativeCode;
            String recommendedMode = canUsePatch ? "patch" : "full";

            result.put("ok", true);
            result.put("hasUpdate", hasUpdate);
            result.put("tagName", tag);
            result.put("releaseName", "Auto Minder " + tag);
            result.put("remoteVersionName", remoteVer);
            result.put("remoteVersionCode", remoteCode);
            result.put("minNativeCode", minNativeCode);
            result.put("updateType", updateType);
            result.put("canUsePatch", canUsePatch);
            result.put("recommendedMode", recommendedMode);
            result.put("patchUrl", patchUrl);
            result.put("patchSize", patchSize);
            result.put("apkName", "auto-minder.apk");
            result.put("apkBrowserUrl", apkUrl);
            result.put("apkSize", apkSize);
            result.put("notes", notes.trim());
            return result;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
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
        result.put("minNativeCode", remoteCode);
        result.put("canUsePatch", false);
        result.put("recommendedMode", "full");
        result.put("patchUrl", "");
        result.put("patchSize", 0L);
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
            result.put("canUsePatch", false);
            result.put("recommendedMode", "full");
            result.put("patchUrl", "");
            result.put("patchSize", 0L);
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

    public static void downloadAndApplyPatch(
        final Activity activity,
        final String patchUrl,
        final String patchVersion,
        final int patchCode,
        final ProgressCallback callback
    ) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                File zipFile = new File(activity.getCacheDir(), "www-patch.zip.tmp");
                File tmpDir = new File(activity.getFilesDir(), PATCH_DIR_NAME + "_tmp");
                File activeDir = new File(activity.getFilesDir(), PATCH_DIR_NAME);
                File backupDir = new File(activity.getFilesDir(), PATCH_DIR_NAME + "_bak");
                HttpURLConnection conn = null;
                try {
                    conn = openFollowingRedirects(patchUrl != null ? patchUrl.trim() : "");
                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        callback.onDone(false, "补丁下载失败 (HTTP " + status + ")");
                        return;
                    }

                    long total = conn.getContentLengthLong();
                    long downloaded = 0L;
                    long lastEmit = 0L;

                    try (InputStream is = conn.getInputStream();
                         FileOutputStream fos = new FileOutputStream(zipFile)) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                            downloaded += n;
                            long now = System.currentTimeMillis();
                            if (now - lastEmit >= 100) {
                                lastEmit = now;
                                int pct = total > 0 ? (int) Math.min(95, (downloaded * 95L) / total) : 50;
                                callback.onProgress(pct, downloaded, total);
                            }
                        }
                        fos.getFD().sync();
                    }

                    if (zipFile.length() < 1000L || zipFile.length() > 15L * 1024L * 1024L) {
                        //noinspection ResultOfMethodCallIgnored
                        zipFile.delete();
                        callback.onDone(false, "补丁包大小异常，已中止安装");
                        return;
                    }

                    deleteRecursively(tmpDir);
                    if (!tmpDir.mkdirs()) {
                        callback.onDone(false, "无法创建补丁临时目录");
                        return;
                    }

                    extractWebPatchZip(zipFile, tmpDir);
                    //noinspection ResultOfMethodCallIgnored
                    zipFile.delete();

                    // Validate required web files exist and are non-empty
                    File idx = new File(tmpDir, "index.html");
                    File css = new File(tmpDir, "app.css");
                    File js = new File(tmpDir, "app.js");
                    if (!idx.isFile() || idx.length() < 200
                        || !css.isFile() || css.length() < 200
                        || !js.isFile() || js.length() < 200) {
                        deleteRecursively(tmpDir);
                        callback.onDone(false, "补丁文件校验不完整，已自动回滚");
                        return;
                    }

                    JSONObject meta = new JSONObject();
                    meta.put("patchVersion", stripV(patchVersion));
                    meta.put("patchCode", patchCode);
                    meta.put("baseNativeCode", getNativeVersionCode(activity));
                    meta.put("appliedAt", System.currentTimeMillis());
                    writeFileText(new File(tmpDir, PATCH_META_FILE), meta.toString());

                    // Atomic swap
                    deleteRecursively(backupDir);
                    if (activeDir.exists()) {
                        if (!activeDir.renameTo(backupDir)) {
                            deleteRecursively(activeDir);
                        }
                    }
                    if (!tmpDir.renameTo(activeDir)) {
                        if (backupDir.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            backupDir.renameTo(activeDir);
                        }
                        callback.onDone(false, "补丁切换失败，已恢复旧版");
                        return;
                    }
                    deleteRecursively(backupDir);

                    callback.onProgress(100, downloaded, total > 0 ? total : downloaded);
                    callback.onDone(true, "PATCH_APPLIED");
                } catch (Exception e) {
                    deleteRecursively(tmpDir);
                    if (zipFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        zipFile.delete();
                    }
                    callback.onDone(false, "补丁更新异常：" + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
        }).start();
    }

    private static void extractWebPatchZip(File zipFile, File destDir) throws Exception {
        String destCanonical = destDir.getCanonicalPath();
        try (ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile))) {
            ZipEntry entry;
            byte[] buf = new byte[8192];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (name == null) continue;
                name = name.replace('\\', '/');
                while (name.startsWith("/")) name = name.substring(1);
                if (name.startsWith("www/")) {
                    name = name.substring("www/".length());
                }
                if (name.isEmpty() || name.contains("..")) {
                    zis.closeEntry();
                    continue;
                }
                File outFile = new File(destDir, name);
                String outCanonical = outFile.getCanonicalPath();
                if (!outCanonical.startsWith(destCanonical + File.separator)) {
                    throw new SecurityException("Invalid zip entry path: " + name);
                }
                if (entry.isDirectory()) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.mkdirs();
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int len;
                        while ((len = zis.read(buf)) != -1) {
                            fos.write(buf, 0, len);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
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
                    callback.onDone(true, "APK_READY");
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
            conn.setRequestProperty("User-Agent", "AutoMinder-Android-Updater/1.4");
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

    private static boolean deleteRecursively(File file) {
        if (file == null || !file.exists()) return true;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        return file.delete();
    }

    private static String readFileText(File file) throws Exception {
        try (FileInputStream fis = new FileInputStream(file)) {
            return readStream(fis);
        }
    }

    private static void writeFileText(File file, String content) throws Exception {
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
            fos.getFD().sync();
        }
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

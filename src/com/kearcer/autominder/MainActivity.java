package com.kearcer.autominder;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.local";
    private static final String START_URL = "https://" + APP_HOST + "/www/index.html";
    private static WeakReference<MainActivity> liveInstance = new WeakReference<MainActivity>(null);

    private WebView webView;
    private volatile String pendingUnlockId = "";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        liveInstance = new WeakReference<MainActivity>(this);

        // Style status bar to match warm paper canvas (#F4F1EC) with dark status icons
        try {
            Window window = getWindow();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                window.setStatusBarColor(0xFFF4F1EC);
                View decor = window.getDecorView();
                decor.setSystemUiVisibility(decor.getSystemUiVisibility() | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
            }
        } catch (Exception ignored) {}

        AlarmReceiver.ensureNotificationChannel(this);
        handleUnlockIntent(getIntent());
        AlarmScheduler.syncAlarms(this, false);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFFF4F1EC);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.setWebViewClient(new LocalAssetWebViewClient());
        webView.setWebChromeClient(new LocalWebChromeClient());
        webView.loadUrl(START_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String unlockedId = handleUnlockIntent(intent);
        if (unlockedId != null && !unlockedId.isEmpty()) {
            AlarmScheduler.syncAlarms(this, false);
            dispatchJsRefresh(unlockedId);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        liveInstance = new WeakReference<MainActivity>(this);
        if (webView != null) {
            webView.resumeTimers();
            webView.onResume();
        }
        dispatchJsRefresh("");
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
            webView.pauseTimers();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript(
                "(function(){ return window.handleAndroidBack ? window.handleAndroidBack() : false; })()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (!"true".equals(value)) {
                            MainActivity.super.onBackPressed();
                        }
                    }
                }
            );
        } else {
            super.onBackPressed();
        }
    }

    private String handleUnlockIntent(Intent intent) {
        if (intent == null) return "";
        String id = intent.getStringExtra("unlock_reminder_id");
        if (id != null && !id.trim().isEmpty()) {
            StateStore.markReminderChestReady(this, id.trim());
            pendingUnlockId = id.trim();
            intent.removeExtra("unlock_reminder_id");
            return id.trim();
        }
        return "";
    }

    public static void notifyLiveRefresh(String reminderId) {
        final MainActivity act = liveInstance.get();
        if (act != null && !act.isFinishing()) {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    act.dispatchJsRefresh("");
                }
            });
        }
    }

    private void dispatchJsRefresh(String unlockedId) {
        if (webView == null) return;
        final String safeId = unlockedId == null ? "" : unlockedId.replace("'", "");
        webView.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                        "if (window.onNativeStateRefresh) { window.onNativeStateRefresh('" + safeId + "'); }",
                        null
                    );
                }
            }
        });
    }

    private void reloadWebUiNow() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.clearCache(true);
                    webView.loadUrl(START_URL);
                }
            }
        });
    }

    private class LocalWebChromeClient extends WebChromeClient {
        @Override
        public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
            if (isFinishing()) {
                result.cancel();
                return true;
            }
            new AlertDialog.Builder(MainActivity.this)
                .setMessage(message != null ? message : "")
                .setPositiveButton("知道了", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        result.confirm();
                    }
                })
                .setOnCancelListener(new DialogInterface.OnCancelListener() {
                    @Override
                    public void onCancel(DialogInterface dialog) {
                        result.cancel();
                    }
                })
                .show();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
            if (isFinishing()) {
                result.cancel();
                return true;
            }
            new AlertDialog.Builder(MainActivity.this)
                .setMessage(message != null ? message : "")
                .setPositiveButton("确认", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        result.confirm();
                    }
                })
                .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        result.cancel();
                    }
                })
                .setOnCancelListener(new DialogInterface.OnCancelListener() {
                    @Override
                    public void onCancel(DialogInterface dialog) {
                        result.cancel();
                    }
                })
                .show();
            return true;
        }
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri != null && APP_HOST.equals(uri.getHost())) {
                String path = uri.getPath();
                if (path != null && path.startsWith("/")) {
                    path = path.substring(1);
                }
                if (path == null || path.isEmpty()) {
                    path = "www/index.html";
                }
                try {
                    String mime = guessMime(path);
                    String encoding = mime.startsWith("text/") || mime.contains("json") || mime.contains("javascript")
                        ? "UTF-8" : null;

                    // 1. Prefer hot-patched www/ assets if a valid web patch is installed
                    InputStream patched = AppUpdater.openPatchedAssetIfPresent(MainActivity.this, path);
                    if (patched != null) {
                        Map<String, String> headers = new HashMap<String, String>();
                        headers.put("Cache-Control", "no-store, max-age=0");
                        return new WebResourceResponse(mime, encoding, 200, "OK", headers, patched);
                    }

                    // 2. Fallback to built-in APK assets (including all 10,809 cards)
                    InputStream is = getAssets().open(path);
                    if (path.startsWith("www/")) {
                        Map<String, String> headers = new HashMap<String, String>();
                        headers.put("Cache-Control", "no-store, max-age=0");
                        return new WebResourceResponse(mime, encoding, 200, "OK", headers, is);
                    }
                    return new WebResourceResponse(mime, encoding, is);
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                }
            }
            return super.shouldInterceptRequest(view, request);
        }

        private String guessMime(String path) {
            String lower = path.toLowerCase();
            if (lower.endsWith(".html")) return "text/html";
            if (lower.endsWith(".css")) return "text/css";
            if (lower.endsWith(".js")) return "application/javascript";
            if (lower.endsWith(".json")) return "application/json";
            if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
            if (lower.endsWith(".png")) return "image/png";
            if (lower.endsWith(".webp")) return "image/webp";
            if (lower.endsWith(".svg")) return "image/svg+xml";
            return "application/octet-stream";
        }
    }

    private class AndroidBridge {
        @JavascriptInterface
        public String getState() {
            return StateStore.readStateJson(MainActivity.this);
        }

        @JavascriptInterface
        public void saveState(String json) {
            StateStore.writeStateJson(MainActivity.this, json);
            AlarmScheduler.syncAlarms(MainActivity.this, false);
        }

        @JavascriptInterface
        public void saveStateQuiet(String json) {
            StateStore.writeStateJson(MainActivity.this, json);
        }

        @JavascriptInterface
        public String getConfig() {
            return StateStore.readConfigJson(MainActivity.this);
        }

        @JavascriptInterface
        public void saveConfig(String json) {
            StateStore.writeConfigJson(MainActivity.this, json);
            AlarmScheduler.syncAlarms(MainActivity.this, false);
        }

        @JavascriptInterface
        public void saveConfigQuiet(String json) {
            StateStore.writeConfigJson(MainActivity.this, json);
        }

        @JavascriptInterface
        public void dismissNotification(String reminderId) {
            AlarmReceiver.cancelReminderNotification(MainActivity.this, reminderId);
        }

        @JavascriptInterface
        public void syncAlarms() {
            AlarmScheduler.syncAlarms(MainActivity.this, true);
        }

        @JavascriptInterface
        public String getPowerStats() {
            return AlarmScheduler.getPowerStats(MainActivity.this).toString();
        }

        @JavascriptInterface
        public String consumePendingUnlockId() {
            String val = pendingUnlockId;
            pendingUnlockId = "";
            return val != null ? val : "";
        }

        @JavascriptInterface
        public void scheduleQuickTest(String reminderId, String title, String note, int delaySeconds) {
            long fireAt = System.currentTimeMillis() + Math.max(2, delaySeconds) * 1000L;
            AlarmScheduler.scheduleQuickTest(MainActivity.this, reminderId, title, note, fireAt);
        }

        @JavascriptInterface
        public String getPermissionStatus() {
            JSONObject obj = new JSONObject();
            try {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                boolean notifOk = nm != null && nm.areNotificationsEnabled();
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                boolean batteryOk = Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                    || (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()));
                boolean exactAlarmOk = AlarmScheduler.canScheduleExactAlarmsCompat(MainActivity.this);
                obj.put("notificationsEnabled", notifOk);
                obj.put("ignoringBatteryOptimizations", batteryOk);
                obj.put("exactAlarmAllowed", exactAlarmOk);
                obj.put("sdkInt", Build.VERSION.SDK_INT);
            } catch (Exception ignored) {}
            return obj.toString();
        }

        @JavascriptInterface
        public void openExactAlarmSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (Build.VERSION.SDK_INT >= 31) {
                            Intent intent = new Intent("android.settings.REQUEST_SCHEDULE_EXACT_ALARM");
                            intent.setData(Uri.parse("package:" + getPackageName()));
                            startActivity(intent);
                            return;
                        }
                    } catch (Exception ignored) {}
                    openAppDetailsSettings();
                }
            });
        }

        @JavascriptInterface
        public void openAppDetailsSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(intent);
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent();
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                        } else {
                            intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                            intent.setData(Uri.parse("package:" + getPackageName()));
                        }
                        startActivity(intent);
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                            intent.setData(Uri.parse("package:" + getPackageName()));
                            startActivity(intent);
                            return;
                        }
                    } catch (Exception ignored) {}
                    openAppDetailsSettings();
                }
            });
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v == null) return;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createOneShot(Math.max(8, ms), VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    //noinspection deprecation
                    v.vibrate(Math.max(8, ms));
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void copyToClipboard(final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm != null) {
                            cm.setPrimaryClip(ClipData.newPlainText("AutoMinderBackup", text));
                        }
                    } catch (Exception ignored) {}
                }
            });
        }

        @JavascriptInterface
        public String getAppVersionInfo() {
            return AppUpdater.getInstalledVersion(MainActivity.this).toString();
        }

        @JavascriptInterface
        public void checkForUpdate(final String owner, final String repo) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    final JSONObject res = AppUpdater.checkLatestRelease(MainActivity.this, owner, repo);
                    final String jsonLiteral = JSONObject.quote(res.toString());
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                    "if (window.onUpdateCheckResult) { window.onUpdateCheckResult(JSON.parse(" + jsonLiteral + ")); }",
                                    null
                                );
                            }
                        }
                    });
                }
            }).start();
        }

        @JavascriptInterface
        public void downloadAndApplyPatch(final String patchUrl, final String patchVersion, final int patchCode) {
            AppUpdater.downloadAndApplyPatch(
                MainActivity.this,
                patchUrl,
                patchVersion,
                patchCode,
                createUpdateProgressCallback()
            );
        }

        @JavascriptInterface
        public void downloadAndInstallUpdate(final String browserUrl) {
            AppUpdater.downloadAndInstall(
                MainActivity.this,
                browserUrl,
                createUpdateProgressCallback()
            );
        }

        @JavascriptInterface
        public void reloadAppWebView() {
            reloadWebUiNow();
        }

        @JavascriptInterface
        public void clearWebPatch() {
            AppUpdater.clearActivePatch(MainActivity.this);
            reloadWebUiNow();
        }

        private AppUpdater.ProgressCallback createUpdateProgressCallback() {
            return new AppUpdater.ProgressCallback() {
                @Override
                public void onProgress(final int percent, final long downloadedBytes, final long totalBytes) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                    "if (window.onUpdateDownloadProgress) { window.onUpdateDownloadProgress("
                                        + percent + "," + downloadedBytes + "," + totalBytes + "); }",
                                    null
                                );
                            }
                        }
                    });
                }

                @Override
                public void onDone(final boolean ok, final String message) {
                    final String msgLiteral = JSONObject.quote(message != null ? message : "");
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                    "if (window.onUpdateDownloadDone) { window.onUpdateDownloadDone("
                                        + (ok ? "true" : "false") + "," + msgLiteral + "); }",
                                    null
                                );
                            }
                        }
                    });
                }
            };
        }
    }
}

package com.kearcer.autominder;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

public final class StateStore {
    private static final String STATE_FILE = "auto_minder_state.json";
    private static final String CONFIG_FILE = "auto_minder_config.json";
    private static final Object LOCK = new Object();

    private StateStore() {}

    public static String nowIso() {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US);
        return sdf.format(new Date());
    }

    public static String defaultStateJson() {
        return "{\"version\":1,\"coins\":0,\"totalEarnedCoins\":0,\"totalSpentCoins\":0,"
            + "\"totalChestsOpened\":0,\"totalPacksOpened\":0,\"updatedAt\":\"" + nowIso() + "\","
            + "\"reminders\":[],\"coinHistory\":[],\"packHistory\":[],\"cardCollection\":{},\"deletedIds\":[],\"bugReports\":[]}";
    }

    public static String defaultConfigJson() {
        return "{\"lastTab\":\"home\",\"lastHomeFilter\":\"all\",\"lastAlbumFilter\":\"ALL\","
            + "\"updateOwner\":\"kearcer\",\"updateRepo\":\"auto_minder\","
            + "\"chestNagEnabled\":true,\"chestNagQuietNight\":false}";
    }

    public static String readStateJson(Context context) {
        synchronized (LOCK) {
            String raw = readFile(new File(context.getFilesDir(), STATE_FILE));
            if (raw == null || raw.trim().isEmpty()) {
                return defaultStateJson();
            }
            return raw;
        }
    }

    public static void writeStateJson(Context context, String json) {
        synchronized (LOCK) {
            writeFileAtomic(new File(context.getFilesDir(), STATE_FILE), json);
        }
    }

    public static String readConfigJson(Context context) {
        synchronized (LOCK) {
            String raw = readFile(new File(context.getFilesDir(), CONFIG_FILE));
            if (raw == null || raw.trim().isEmpty()) {
                return defaultConfigJson();
            }
            return raw;
        }
    }

    public static void writeConfigJson(Context context, String json) {
        synchronized (LOCK) {
            writeFileAtomic(new File(context.getFilesDir(), CONFIG_FILE), json);
        }
    }

    public static JSONObject readConfigObject(Context context) {
        try {
            return new JSONObject(readConfigJson(context));
        } catch (Exception e) {
            try {
                return new JSONObject(defaultConfigJson());
            } catch (Exception ignored) {
                return new JSONObject();
            }
        }
    }

    /**
     * Marks all due pending reminders (scheduled <= now + 10s, or matching forceId) as pushed
     * in a single file write to minimize disk I/O and CPU wakeups.
     */
    public static List<JSONObject> markDueRemindersPushed(Context context, String forceId) {
        List<JSONObject> fired = new ArrayList<JSONObject>();
        synchronized (LOCK) {
            try {
                JSONObject state = new JSONObject(readStateJson(context));
                JSONArray reminders = state.optJSONArray("reminders");
                if (reminders == null) return fired;

                long nowMs = System.currentTimeMillis();
                String nowStr = nowIso();
                boolean changed = false;

                for (int i = 0; i < reminders.length(); i++) {
                    JSONObject item = reminders.optJSONObject(i);
                    if (item == null) continue;
                    String id = item.optString("id");
                    String status = item.optString("status", "pending");
                    if (!"pending".equals(status)) continue;

                    boolean matchForce = forceId != null && !forceId.isEmpty() && forceId.equals(id);
                    long scheduledMs = AlarmScheduler.parseLocalScheduleMillis(
                        item.optString("date"),
                        item.optString("time", "08:00")
                    );
                    boolean dueNow = scheduledMs > 0 && scheduledMs <= (nowMs + 10000L);

                    if (matchForce || dueNow) {
                        item.put("status", "pushed");
                        item.put("pushedAt", nowStr);
                        item.put("lastNotifiedAtMs", nowMs);
                        item.put("nagCount", 0);
                        changed = true;
                        fired.add(item);
                    }
                }

                if (changed) {
                    state.put("updatedAt", nowStr);
                    writeFileAtomic(new File(context.getFilesDir(), STATE_FILE), state.toString());
                }
            } catch (Exception ignored) {}
        }
        return fired;
    }

    /**
     * Finds unopened reminders (status == pushed or chest_ready) that have reached the 30-min nag interval,
     * updates their lastNotifiedAtMs & nagCount in a single write, and returns them.
     */
    public static List<JSONObject> collectDueNagReminders(Context context, long intervalMs) {
        List<JSONObject> due = new ArrayList<JSONObject>();
        synchronized (LOCK) {
            try {
                JSONObject state = new JSONObject(readStateJson(context));
                JSONArray reminders = state.optJSONArray("reminders");
                if (reminders == null) return due;

                long nowMs = System.currentTimeMillis();
                String nowStr = nowIso();
                boolean changed = false;

                for (int i = 0; i < reminders.length(); i++) {
                    JSONObject item = reminders.optJSONObject(i);
                    if (item == null) continue;
                    String status = item.optString("status", "pending");
                    if (!"pushed".equals(status) && !"chest_ready".equals(status)) continue;

                    long lastMs = item.optLong("lastNotifiedAtMs", 0L);
                    if (lastMs <= 0L) {
                        lastMs = parseIsoOrFallback(item.optString("pushedAt"), nowMs - intervalMs);
                    }
                    // Tolerance of 30 seconds for exact alarm jitter
                    if (nowMs - lastMs >= (intervalMs - 30000L)) {
                        item.put("lastNotifiedAtMs", nowMs);
                        item.put("nagCount", item.optInt("nagCount", 0) + 1);
                        changed = true;
                        due.add(item);
                    }
                }

                if (changed) {
                    state.put("updatedAt", nowStr);
                    writeFileAtomic(new File(context.getFilesDir(), STATE_FILE), state.toString());
                }
            } catch (Exception ignored) {}
        }
        return due;
    }

    public static boolean markReminderChestReady(Context context, String reminderId) {
        if (reminderId == null || reminderId.trim().isEmpty()) return false;
        synchronized (LOCK) {
            try {
                JSONObject state = new JSONObject(readStateJson(context));
                JSONArray reminders = state.optJSONArray("reminders");
                if (reminders == null) return false;

                long nowMs = System.currentTimeMillis();
                String nowStr = nowIso();
                for (int i = 0; i < reminders.length(); i++) {
                    JSONObject item = reminders.optJSONObject(i);
                    if (item == null) continue;
                    if (reminderId.equals(item.optString("id"))) {
                        String status = item.optString("status", "pending");
                        if ("opened".equals(status)) {
                            return false;
                        }
                        if (!"chest_ready".equals(status)) {
                            item.put("status", "chest_ready");
                            if (item.isNull("pushedAt") || item.optString("pushedAt").isEmpty()) {
                                item.put("pushedAt", nowStr);
                            }
                            if (item.optLong("lastNotifiedAtMs", 0L) <= 0L) {
                                item.put("lastNotifiedAtMs", nowMs);
                            }
                            item.put("openedAt", nowStr);
                            state.put("updatedAt", nowStr);
                            writeFileAtomic(new File(context.getFilesDir(), STATE_FILE), state.toString());
                        }
                        return true;
                    }
                }
            } catch (Exception ignored) {}
            return false;
        }
    }

    public static List<JSONObject> getAllReminders(Context context) {
        List<JSONObject> result = new ArrayList<JSONObject>();
        synchronized (LOCK) {
            try {
                JSONObject state = new JSONObject(readStateJson(context));
                JSONArray reminders = state.optJSONArray("reminders");
                if (reminders == null) return result;
                for (int i = 0; i < reminders.length(); i++) {
                    JSONObject item = reminders.optJSONObject(i);
                    if (item != null) result.add(item);
                }
            } catch (Exception ignored) {}
        }
        return result;
    }

    public static long parseIsoOrFallback(String iso, long fallbackMs) {
        if (iso == null || iso.trim().isEmpty()) return fallbackMs;
        try {
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US);
            Date d = sdf.parse(iso.trim());
            return d != null ? d.getTime() : fallbackMs;
        } catch (Exception e) {
            return fallbackMs;
        }
    }

    private static String readFile(File file) {
        if (!file.exists()) return null;
        try (FileInputStream fis = new FileInputStream(file);
             ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = fis.read(buf)) != -1) {
                baos.write(buf, 0, n);
            }
            return new String(baos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private static void writeFileAtomic(File file, String content) {
        File tmp = new File(file.getAbsolutePath() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
            fos.getFD().sync();
        } catch (Exception e) {
            return;
        }
        if (file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
        //noinspection ResultOfMethodCallIgnored
        tmp.renameTo(file);
    }
}

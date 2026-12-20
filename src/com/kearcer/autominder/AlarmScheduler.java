package com.kearcer.autominder;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

import java.lang.reflect.Method;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Battery-optimized single-alarm-chaining scheduler:
 * - Maintains AT MOST ONE active AlarmManager slot for the earliest pending reminder.
 * - Maintains AT MOST ONE coalesced 30-minute nag alarm ONLY when unopened chests/reminders exist.
 * - Registers ZERO alarms when idle (0% background battery drain).
 */
public final class AlarmScheduler {
    public static final String ACTION_ALARM_FIRE = "com.kearcer.autominder.ALARM_FIRE";
    public static final String ACTION_NAG_FIRE = "com.kearcer.autominder.NAG_FIRE";
    public static final long NAG_INTERVAL_MS = 30L * 60L * 1000L; // 30 minutes

    private static final int REQ_NEXT_REMINDER = 10001;
    private static final int REQ_CHEST_NAG = 10002;
    private static final int REQ_QUICK_TEST = 10003;
    private static final int FLAG_IMMUTABLE_COMPAT = 0x04000000;

    private static volatile long lastScheduledPrimaryMs = -1L;
    private static volatile long lastScheduledNagMs = -1L;

    private AlarmScheduler() {}

    public static int requestCodeFor(String reminderId) {
        if (reminderId == null) return 1;
        return 20000 + (reminderId.hashCode() & 0x0fffffff);
    }

    public static boolean canScheduleExactAlarmsCompat(Context context) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;
        try {
            Method m = AlarmManager.class.getMethod("canScheduleExactAlarms");
            Object res = m.invoke(am);
            return Boolean.TRUE.equals(res);
        } catch (Exception e) {
            return true;
        }
    }

    public static long parseLocalScheduleMillis(String dateStr, String timeStr) {
        if (dateStr == null || dateStr.trim().isEmpty()) return -1L;
        String t = (timeStr == null || timeStr.trim().isEmpty()) ? "08:00" : timeStr.trim();
        if (t.length() == 5) t = t + ":00";
        try {
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US);
            sdf.setLenient(false);
            Date parsed = sdf.parse(dateStr.trim() + " " + t);
            return parsed != null ? parsed.getTime() : -1L;
        } catch (Exception e) {
            return -1L;
        }
    }

    /**
     * Synchronizes the single next primary alarm and the single coalesced 30-min chest nag alarm.
     * Skips redundant AlarmManager IPC when timestamps are unchanged to save battery.
     */
    public static synchronized void syncAlarms(Context context, boolean force) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        List<JSONObject> all = StateStore.getAllReminders(context);
        JSONObject cfg = StateStore.readConfigObject(context);
        boolean nagEnabled = cfg.optBoolean("chestNagEnabled", true);
        boolean quietNight = cfg.optBoolean("chestNagQuietNight", false);

        long nowMs = System.currentTimeMillis();
        long earliestPendingMs = Long.MAX_VALUE;
        String earliestPendingId = "";
        long earliestNagMs = Long.MAX_VALUE;

        for (JSONObject item : all) {
            String status = item.optString("status", "pending");
            if ("pending".equals(status)) {
                long ms = parseLocalScheduleMillis(item.optString("date"), item.optString("time", "08:00"));
                if (ms > 0 && ms < earliestPendingMs) {
                    earliestPendingMs = ms;
                    earliestPendingId = item.optString("id");
                }
            } else if (nagEnabled && ("pushed".equals(status) || "chest_ready".equals(status))) {
                long lastMs = item.optLong("lastNotifiedAtMs", 0L);
                if (lastMs <= 0L) {
                    lastMs = StateStore.parseIsoOrFallback(item.optString("pushedAt"), nowMs);
                }
                long nextNag = lastMs + NAG_INTERVAL_MS;
                if (nextNag < earliestNagMs) {
                    earliestNagMs = nextNag;
                }
            }
        }

        // 1. Primary next pending reminder (at most 1 AlarmClock slot)
        if (earliestPendingMs < Long.MAX_VALUE) {
            long fireAt = Math.max(earliestPendingMs, nowMs + 1500L);
            if (force || Math.abs(fireAt - lastScheduledPrimaryMs) >= 1000L) {
                scheduleExactClock(context, am, REQ_NEXT_REMINDER, ACTION_ALARM_FIRE, earliestPendingId, fireAt);
                lastScheduledPrimaryMs = fireAt;
            }
        } else {
            if (force || lastScheduledPrimaryMs > 0L) {
                cancelSlot(context, am, REQ_NEXT_REMINDER, ACTION_ALARM_FIRE);
                lastScheduledPrimaryMs = -1L;
            }
        }

        // 2. Coalesced 30-min nag alarm for unopened chests (at most 1 slot, zero when all opened)
        if (nagEnabled && earliestNagMs < Long.MAX_VALUE) {
            long nagAt = Math.max(earliestNagMs, nowMs + 5000L);
            if (quietNight) {
                nagAt = adjustOutOfQuietHours(nagAt);
            }
            if (force || Math.abs(nagAt - lastScheduledNagMs) >= 2000L) {
                scheduleExactClock(context, am, REQ_CHEST_NAG, ACTION_NAG_FIRE, "", nagAt);
                lastScheduledNagMs = nagAt;
            }
        } else {
            if (force || lastScheduledNagMs > 0L) {
                cancelSlot(context, am, REQ_CHEST_NAG, ACTION_NAG_FIRE);
                lastScheduledNagMs = -1L;
            }
        }
    }

    public static void rescheduleAll(Context context) {
        syncAlarms(context, true);
    }

    public static void scheduleQuickTest(Context context, String reminderId, String title, String note, long triggerAtMillis) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction(ACTION_ALARM_FIRE);
        intent.putExtra("reminder_id", reminderId);
        intent.putExtra("reminder_title", title != null ? title : "测试提醒");
        intent.putExtra("reminder_note", note != null ? note : "");

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE_COMPAT;
        PendingIntent firePi = PendingIntent.getBroadcast(context, REQ_QUICK_TEST, intent, flags);
        Intent showIntent = new Intent(context, MainActivity.class);
        showIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent showPi = PendingIntent.getActivity(context, REQ_QUICK_TEST, showIntent, flags);

        long fireAt = Math.max(triggerAtMillis, System.currentTimeMillis() + 1500L);
        setAlarmWithFallback(am, fireAt, showPi, firePi);
    }

    public static JSONObject getPowerStats(Context context) {
        JSONObject obj = new JSONObject();
        try {
            List<JSONObject> all = StateStore.getAllReminders(context);
            int pendingCount = 0;
            int unopenedChestCount = 0;
            for (JSONObject item : all) {
                String st = item.optString("status", "pending");
                if ("pending".equals(st)) pendingCount++;
                else if ("pushed".equals(st) || "chest_ready".equals(st)) unopenedChestCount++;
            }
            JSONObject cfg = StateStore.readConfigObject(context);
            boolean nagEnabled = cfg.optBoolean("chestNagEnabled", true);
            int activeAlarmSlots = (pendingCount > 0 ? 1 : 0) + (nagEnabled && unopenedChestCount > 0 ? 1 : 0);
            obj.put("activeAlarmSlots", activeAlarmSlots);
            obj.put("pendingCount", pendingCount);
            obj.put("unopenedChestCount", unopenedChestCount);
            obj.put("nextPrimaryMs", lastScheduledPrimaryMs > 0 ? lastScheduledPrimaryMs : 0L);
            obj.put("nextNagMs", lastScheduledNagMs > 0 ? lastScheduledNagMs : 0L);
        } catch (Exception ignored) {}
        return obj;
    }

    private static void scheduleExactClock(
        Context context,
        AlarmManager am,
        int reqCode,
        String action,
        String reminderId,
        long fireAt
    ) {
        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction(action);
        if (reminderId != null && !reminderId.isEmpty()) {
            intent.putExtra("reminder_id", reminderId);
        }

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE_COMPAT;
        PendingIntent firePi = PendingIntent.getBroadcast(context, reqCode, intent, flags);

        Intent showIntent = new Intent(context, MainActivity.class);
        showIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent showPi = PendingIntent.getActivity(context, reqCode, showIntent, flags);

        setAlarmWithFallback(am, fireAt, showPi, firePi);
    }

    private static void setAlarmWithFallback(AlarmManager am, long fireAt, PendingIntent showPi, PendingIntent firePi) {
        try {
            AlarmManager.AlarmClockInfo clockInfo = new AlarmManager.AlarmClockInfo(fireAt, showPi);
            am.setAlarmClock(clockInfo, firePi);
        } catch (SecurityException se) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, firePi);
                } else {
                    am.setExact(AlarmManager.RTC_WAKEUP, fireAt, firePi);
                }
            } catch (SecurityException se2) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, firePi);
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, fireAt, firePi);
                }
            }
        }
    }

    private static void cancelSlot(Context context, AlarmManager am, int reqCode, String action) {
        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_NO_CREATE | FLAG_IMMUTABLE_COMPAT;
        PendingIntent pi = PendingIntent.getBroadcast(context, reqCode, intent, flags);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    /**
     * When quiet night mode is enabled, defers 23:00-07:30 chest nag alarms to 07:30 next morning.
     */
    private static long adjustOutOfQuietHours(long candidateMs) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(candidateMs);
        int hour = cal.get(Calendar.HOUR_OF_DAY);
        int min = cal.get(Calendar.MINUTE);
        int totalMin = hour * 60 + min;
        if (totalMin >= 23 * 60) {
            cal.add(Calendar.DAY_OF_YEAR, 1);
            cal.set(Calendar.HOUR_OF_DAY, 7);
            cal.set(Calendar.MINUTE, 30);
            cal.set(Calendar.SECOND, 0);
            cal.set(Calendar.MILLISECOND, 0);
            return cal.getTimeInMillis();
        }
        if (totalMin < 7 * 60 + 30) {
            cal.set(Calendar.HOUR_OF_DAY, 7);
            cal.set(Calendar.MINUTE, 30);
            cal.set(Calendar.SECOND, 0);
            cal.set(Calendar.MILLISECOND, 0);
            return cal.getTimeInMillis();
        }
        return candidateMs;
    }
}

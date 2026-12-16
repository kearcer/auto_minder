package com.kearcer.autominder;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

import java.lang.reflect.Method;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;

public final class AlarmScheduler {
    private static final int FLAG_IMMUTABLE_COMPAT = 0x04000000;

    private AlarmScheduler() {}

    public static int requestCodeFor(String reminderId) {
        if (reminderId == null) return 1;
        return (reminderId.hashCode() & 0x7fffffff);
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

    public static void schedule(Context context, String reminderId, String title, String note, long triggerAtMillis) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null || reminderId == null || reminderId.isEmpty()) return;

        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction("com.kearcer.autominder.ALARM_FIRE");
        intent.putExtra("reminder_id", reminderId);
        intent.putExtra("reminder_title", title != null ? title : "待办提醒");
        intent.putExtra("reminder_note", note != null ? note : "");

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE_COMPAT;
        PendingIntent firePi = PendingIntent.getBroadcast(context, requestCodeFor(reminderId), intent, flags);

        Intent showIntent = new Intent(context, MainActivity.class);
        showIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent showPi = PendingIntent.getActivity(context, requestCodeFor(reminderId), showIntent, flags);

        long fireAt = Math.max(triggerAtMillis, System.currentTimeMillis() + 1500L);
        try {
            // Prefer setAlarmClock (highest Android alarm priority, immune to Doze & OEM batching)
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

    public static void cancel(Context context, String reminderId) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null || reminderId == null || reminderId.isEmpty()) return;

        Intent intent = new Intent(context, AlarmReceiver.class);
        intent.setAction("com.kearcer.autominder.ALARM_FIRE");
        int flags = PendingIntent.FLAG_NO_CREATE | FLAG_IMMUTABLE_COMPAT;
        PendingIntent pi = PendingIntent.getBroadcast(context, requestCodeFor(reminderId), intent, flags);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    public static void rescheduleAll(Context context) {
        List<JSONObject> pending = StateStore.getPendingReminders(context);
        for (JSONObject item : pending) {
            String id = item.optString("id");
            String title = item.optString("title", "待办提醒");
            String note = item.optString("note", "");
            long triggerAt = parseLocalScheduleMillis(item.optString("date"), item.optString("time", "08:00"));
            if (triggerAt > 0) {
                schedule(context, id, title, note, triggerAt);
            }
        }
    }
}

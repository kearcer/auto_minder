package com.kearcer.autominder;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;

import org.json.JSONObject;

import java.util.List;

public class AlarmReceiver extends BroadcastReceiver {
    public static final String CHANNEL_ID = "auto_minder_reminders";
    public static final int NAG_NOTIFICATION_ID = 19999;
    private static final int FLAG_IMMUTABLE_COMPAT = 0x04000000;

    @Override
    public void onReceive(Context context, Intent intent) {
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wl = null;
        try {
            if (pm != null) {
                wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AutoMinder:AlarmWake");
                wl.acquire(4000L);
            }

            String action = intent != null ? intent.getAction() : "";
            if (AlarmScheduler.ACTION_NAG_FIRE.equals(action)) {
                handleNagFire(context);
            } else {
                String forceId = intent != null ? intent.getStringExtra("reminder_id") : "";
                handlePrimaryFire(context, forceId);
            }

            // Chain the single next upcoming alarm & single coalesced 30-min nag alarm
            AlarmScheduler.syncAlarms(context, true);
        } finally {
            if (wl != null && wl.isHeld()) {
                try {
                    wl.release();
                } catch (Exception ignored) {}
            }
        }
    }

    private void handlePrimaryFire(Context context, String forceId) {
        List<JSONObject> dueList = StateStore.markDueRemindersPushed(context, forceId);
        if (dueList.isEmpty()) return;

        for (JSONObject item : dueList) {
            String id = item.optString("id");
            String title = item.optString("title", "待办提醒");
            String note = item.optString("note", "");
            showReminderNotification(context, id, title, note, false);
        }
        MainActivity.notifyLiveRefresh("");
    }

    private void handleNagFire(Context context) {
        JSONObject cfg = StateStore.readConfigObject(context);
        if (!cfg.optBoolean("chestNagEnabled", true)) return;

        List<JSONObject> dueNags = StateStore.collectDueNagReminders(context, AlarmScheduler.NAG_INTERVAL_MS);
        if (dueNags.isEmpty()) return;

        if (dueNags.size() == 1) {
            JSONObject item = dueNags.get(0);
            String id = item.optString("id");
            String title = item.optString("title", "待办提醒");
            String status = item.optString("status", "pushed");
            String notifTitle = "chest_ready".equals(status)
                ? ("🎁 宝箱还未开启：" + title)
                : ("⏰ 未查收提醒：" + title);
            String notifBody = "chest_ready".equals(status)
                ? "神秘宝箱正等你开启（随机 30~100 金币）！每 30 分钟提醒一次，开箱后自动停止。"
                : "点开通知即可变身神秘宝箱（30~100 金币）！每 30 分钟提醒一次，开箱后自动停止。";
            showNotificationRaw(context, NAG_NOTIFICATION_ID, id, notifTitle, notifBody);
        } else {
            JSONObject first = dueNags.get(0);
            String firstTitle = first.optString("title", "待办提醒");
            String notifTitle = "🎁 你有 " + dueNags.size() + " 个待开宝箱未处理";
            String notifBody = "包含「" + firstTitle + "」等 " + dueNags.size()
                + " 项提醒，点开开启宝箱领取 30~100 金币（全部开箱后停止每 30 分钟提醒）。";
            showNotificationRaw(context, NAG_NOTIFICATION_ID, first.optString("id"), notifTitle, notifBody);
        }
        MainActivity.notifyLiveRefresh("");
    }

    public static void ensureNotificationChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "待办定时提醒",
                NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription("到点提醒待办，点开通知即可将待办变身为神秘宝箱");
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[]{0, 260, 140, 260});
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(channel);
        }
    }

    public static void cancelReminderNotification(Context context, String reminderId) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (reminderId != null && !reminderId.isEmpty()) {
            nm.cancel(AlarmScheduler.requestCodeFor(reminderId));
        }
        nm.cancel(NAG_NOTIFICATION_ID);
    }

    public static void showReminderNotification(Context context, String reminderId, String title, String note, boolean isNag) {
        String body = (note != null && !note.trim().isEmpty())
            ? note.trim() + " · 点开立即变身神秘宝箱 🎁"
            : "点开本通知进入 App，该待办将立刻变身神秘宝箱（30~100 金币）🎁";
        showNotificationRaw(context, AlarmScheduler.requestCodeFor(reminderId), reminderId, "⏰ " + title, body);
    }

    private static void showNotificationRaw(Context context, int notifId, String reminderId, String title, String body) {
        ensureNotificationChannel(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Intent openIntent = new Intent(context, MainActivity.class);
        openIntent.setAction("com.kearcer.autominder.OPEN_CHEST_" + reminderId);
        openIntent.putExtra("unlock_reminder_id", reminderId);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE_COMPAT;
        PendingIntent contentPi = PendingIntent.getActivity(context, notifId, openIntent, flags);

        Notification.Builder builder = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            ? new Notification.Builder(context, CHANNEL_ID)
            : new Notification.Builder(context);

        builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setPriority(Notification.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL);

        nm.notify(notifId, builder.build());
    }
}

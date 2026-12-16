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

public class AlarmReceiver extends BroadcastReceiver {
    public static final String CHANNEL_ID = "auto_minder_reminders";
    private static final int FLAG_IMMUTABLE_COMPAT = 0x04000000;

    @Override
    public void onReceive(Context context, Intent intent) {
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wl = null;
        try {
            if (pm != null) {
                wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AutoMinder:AlarmWake");
                wl.acquire(5000L);
            }

            String reminderId = intent.getStringExtra("reminder_id");
            String fallbackTitle = intent.getStringExtra("reminder_title");
            String fallbackNote = intent.getStringExtra("reminder_note");
            if (reminderId == null || reminderId.isEmpty()) return;

            JSONObject updated = StateStore.markReminderPushed(context, reminderId);
            String title = updated != null ? updated.optString("title", fallbackTitle) : fallbackTitle;
            String note = updated != null ? updated.optString("note", fallbackNote) : fallbackNote;
            if (title == null || title.isEmpty()) title = "待办提醒";

            showNotification(context, reminderId, title, note);
            MainActivity.notifyLiveRefresh(reminderId);
        } finally {
            if (wl != null && wl.isHeld()) {
                try {
                    wl.release();
                } catch (Exception ignored) {}
            }
        }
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

    public static void showNotification(Context context, String reminderId, String title, String note) {
        ensureNotificationChannel(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Intent openIntent = new Intent(context, MainActivity.class);
        openIntent.setAction("com.kearcer.autominder.OPEN_CHEST_" + reminderId);
        openIntent.putExtra("unlock_reminder_id", reminderId);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | FLAG_IMMUTABLE_COMPAT;
        PendingIntent contentPi = PendingIntent.getActivity(
            context,
            AlarmScheduler.requestCodeFor(reminderId),
            openIntent,
            flags
        );

        String body = (note != null && !note.trim().isEmpty())
            ? note.trim() + " · 点开立即变身神秘宝箱 🎁"
            : "点开本通知进入 App，该待办将立刻变身神秘宝箱（30~100 金币）🎁";

        Notification.Builder builder = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            ? new Notification.Builder(context, CHANNEL_ID)
            : new Notification.Builder(context);

        builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("⏰ " + title)
            .setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(contentPi)
            .setPriority(Notification.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL);

        nm.notify(AlarmScheduler.requestCodeFor(reminderId), builder.build());
    }
}

package com.ecurieinitial.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Calendar;
import java.util.Map;
import java.util.TimeZone;
import java.util.function.LongSupplier;

public class MessagingService extends FirebaseMessagingService {
    private static final String CHANNEL = "ei_native_test";

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(
                CHANNEL, "Écurie Initial – notifications", NotificationManager.IMPORTANCE_HIGH));
        }
    }

    private static boolean quietAt(long at) {
        Calendar clock = Calendar.getInstance(TimeZone.getTimeZone("Europe/Paris"));
        clock.setTimeInMillis(at);
        int hour = clock.get(Calendar.HOUR_OF_DAY);
        return hour < 8 || hour > 22 || hour == 22 && clock.get(Calendar.MINUTE) >= 30;
    }

    @FunctionalInterface
    interface ReceiptReporter {
        void report(String id, String status, String error, long at, long receivedAt, Long originalShownAt);
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        long receivedAt = System.currentTimeMillis();
        Map<String, String> data = message.getData();
        if ("race".equals(data.get("mode"))) {
            deliverRace(this, data, System::currentTimeMillis,
                (id, status, error, at, received, original) ->
                    NativeReceiptWorker.report(this, id, status, error, at, received, original));
            return;
        }
        if (data.containsKey("mode")) return;
        ensureChannel(this);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        RemoteMessage.Notification notification = message.getNotification();
        String title = notification == null ? data.get("title") : notification.getTitle();
        String body = notification == null ? data.get("body") : notification.getBody();
        manager.notify((int) (receivedAt & 0x7fffffff), buildNotification(this, title, body, null, null));
    }

    static void deliverRace(Context context, Map<String, String> data, LongSupplier clock, ReceiptReporter reporter) {
        long receivedAt = clock.getAsLong();
        String id = data.get("receipt_id");
        reporter.report(id, "received", null, receivedAt, receivedAt, null);
        NativePushLock.Outcome outcome = displayRace(context, data, receivedAt, clock);
        reporter.report(id, outcome.status(), outcome.error(), clock.getAsLong(), receivedAt, outcome.originalShownAt());
    }

    private static NativePushLock.Outcome displayRace(Context context, Map<String, String> data, long receivedAt, LongSupplier clock) {
        String tag = data.get("tag");
        String title = data.get("title");
        String body = data.get("body");
        long expiry;
        try {
            expiry = Long.parseLong(data.get("expires_ms"));
        } catch (NumberFormatException ignored) {
            return NativePushLock.Outcome.error("invalid-payload");
        }
        if (tag == null || tag.isEmpty() || tag.length() > 512 || title == null || body == null) {
            return NativePushLock.Outcome.error("invalid-payload");
        }
        if (expiry <= receivedAt || quietAt(receivedAt)) {
            return NativePushLock.Outcome.error("expired-or-quiet");
        }

        NotificationManager manager = context.getSystemService(NotificationManager.class);
        Notification notification;
        try {
            if (manager == null) return NativePushLock.Outcome.error("display-failed");
            if (!manager.areNotificationsEnabled()) return NativePushLock.Outcome.error("permission-disabled");
            ensureChannel(context);
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
                if (channel == null) return NativePushLock.Outcome.error("display-failed");
                if (channel.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    return NativePushLock.Outcome.error("channel-disabled");
                }
            }
            notification = buildNotification(context, title, body, tag, data.get("url"));
        } catch (RuntimeException ignored) {
            // Le système n'a encore reçu aucun appel à notify.
            return NativePushLock.Outcome.error("display-failed");
        }
        long displayAt = clock.getAsLong();
        // L'horloge de réception et celle de publication peuvent franchir la coupure.
        if (expiry <= displayAt || quietAt(displayAt)) {
            return NativePushLock.Outcome.error("expired-or-quiet");
        }
        return NativePushLock.postRace(context, manager, tag, notification, displayAt);
    }

    private static Notification buildNotification(Context context, String title, String body, String tag, String url) {
        String text = body == null ? "Notification de test" : body;
        Intent intent = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (tag != null) {
            if (Build.VERSION.SDK_INT >= 29) intent.setIdentifier(tag);
            intent.putExtra("ei_url", url);
        }
        PendingIntent open = PendingIntent.getActivity(context, tag == null ? 0 : tag.hashCode(), intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(context, CHANNEL) : new Notification.Builder(context);
        builder.setSmallIcon(R.drawable.ei_notification_small)
            .setColor(android.graphics.Color.rgb(244, 119, 33))
            .setContentTitle(title == null ? "Écurie Initial" : title)
            .setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text))
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(open);
        if (tag != null && tag.startsWith("results:")) {
            int medal = switch (tag.substring(tag.lastIndexOf('|') + 1)) {
                case "rank:1" -> R.drawable.ei_podium_gold;
                case "rank:2" -> R.drawable.ei_podium_silver;
                case "rank:3" -> R.drawable.ei_podium_bronze;
                case "rank:4" -> R.drawable.ei_rank_4;
                case "rank:5" -> R.drawable.ei_rank_5;
                case "rank:6" -> R.drawable.ei_rank_6;
                case "rank:7" -> R.drawable.ei_rank_7;
                default -> 0;
            };
            if (medal != 0) builder.setLargeIcon(Icon.createWithResource(context, medal));
        }
        if (Build.VERSION.SDK_INT < 26) builder.setPriority(Notification.PRIORITY_HIGH);
        return builder.build();
    }
}

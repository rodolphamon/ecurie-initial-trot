package com.ecurieinitial.app;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public class MessagingService extends FirebaseMessagingService {
    private static final String CHANNEL="ei_native_test";
    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            context.getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL,"Écurie Initial – test",NotificationManager.IMPORTANCE_HIGH));
        }
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        ensureChannel(this);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        RemoteMessage.Notification n = message.getNotification();
        String title = n == null ? message.getData().get("title") : n.getTitle();
        String body = n == null ? message.getData().get("body") : n.getBody();
        if(title == null) title="Écurie Initial";
        if(body == null) body="Notification de test";
        Intent intent=new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent open=PendingIntent.getActivity(this,0,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder=Build.VERSION.SDK_INT>=26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_notification).setContentTitle(title).setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setContentIntent(open);
        if(Build.VERSION.SDK_INT<26) builder.setPriority(Notification.PRIORITY_HIGH);
        manager.notify((int)(System.currentTimeMillis() & 0x7fffffff),builder.build());
    }
}

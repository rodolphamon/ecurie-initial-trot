package com.ecurieinitial.app;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Calendar;
import java.util.TimeZone;
import java.util.Map;

public class MessagingService extends FirebaseMessagingService {
    private static final String CHANNEL="ei_native_test";
    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            context.getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL,"Écurie Initial – notifications",NotificationManager.IMPORTANCE_HIGH));
        }
    }
    private boolean quietNow(){
        Calendar c=Calendar.getInstance(TimeZone.getTimeZone("Europe/Paris"));
        int hour=c.get(Calendar.HOUR_OF_DAY), minute=c.get(Calendar.MINUTE);
        return hour<8||hour>22||(hour==22&&minute>=30);
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        ensureChannel(this);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        Map<String,String> data=message.getData();
        boolean race="race".equals(data.get("mode"));
        // Fail closed after logout, including delayed messages already accepted by FCM.
        if(race && NativePushLock.isSuspended(this))return;
        String tag=data.get("tag");
        long now=System.currentTimeMillis();
        if(race){
            try { if(Long.parseLong(data.get("expires_ms"))<=now||quietNow()||tag==null||tag.length()>512) return; }
            catch(Exception e){return;}
            SharedPreferences seen=getSharedPreferences("ei_native_seen",MODE_PRIVATE);
            if(seen.contains(tag))return;
            SharedPreferences.Editor cleanup=seen.edit();
            for(Map.Entry<String,?> entry:seen.getAll().entrySet()) if(entry.getValue() instanceof Long && (Long)entry.getValue()<now-3*86400000L)cleanup.remove(entry.getKey());
            cleanup.apply();
        }
        RemoteMessage.Notification n = message.getNotification();
        String title = n == null ? data.get("title") : n.getTitle();
        String body = n == null ? data.get("body") : n.getBody();
        if(title == null) title="Écurie Initial";
        if(body == null) body="Notification de test";
        Intent intent=new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if(race)intent.putExtra("ei_url",data.get("url"));
        PendingIntent open=PendingIntent.getActivity(this,race?tag.hashCode():0,intent,PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder=Build.VERSION.SDK_INT>=26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ei_notification_small)
            .setColor(android.graphics.Color.rgb(244,119,33))
            .setContentTitle(title).setContentText(body)
            .setStyle(new Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setContentIntent(open);
        if(Build.VERSION.SDK_INT<26) builder.setPriority(Notification.PRIORITY_HIGH);
        if(race){
            if(NativePushLock.notifyIfActive(this,manager,tag,builder.build()))
                getSharedPreferences("ei_native_seen",MODE_PRIVATE).edit().putLong(tag,now).commit();
        }else manager.notify((int)(now & 0x7fffffff),builder.build());
    }
}

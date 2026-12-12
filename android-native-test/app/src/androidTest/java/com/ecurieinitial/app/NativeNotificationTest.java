package com.ecurieinitial.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class NativeNotificationTest {
    private static final long RECEIVED = 1796829436000L; // 9 décembre, 16 h 17 heure de Paris.
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final NotificationManager manager = context.getSystemService(NotificationManager.class);
    private final List<Receipt> receipts = new ArrayList<>();
    private final String tag = "before15:isolated-" + UUID.randomUUID();

    record Receipt(String status, String error, long at, long receivedAt, Long originalShownAt) {}

    @Before public void activate() {
        if (Build.VERSION.SDK_INT >= 33) {
            InstrumentationRegistry.getInstrumentation().getUiAutomation()
                .grantRuntimePermission(context.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
        }
        NativePushLock.resume(context);
    }

    @After public void close() {
        NativePushLock.suspend(context);
    }

    private Map<String, String> payload(long expiry) {
        return new HashMap<>(Map.of("mode", "race", "tag", tag, "title", "Test isolé",
            "body", "Circuit Android", "expires_ms", Long.toString(expiry), "receipt_id", UUID.randomUUID().toString()));
    }

    private void deliver(Map<String, String> data) {
        // Le système Android affiche la notification. Les ACK restent dans le test local.
        MessagingService.deliverRace(context, data, () -> RECEIVED, (id, status, error, at, received, original) -> {
            assertEquals(data.get("receipt_id"), id);
            receipts.add(new Receipt(status, error, at, received, original));
        });
    }

    private Notification activeNotification(String notificationTag) {
        for (var notification : manager.getActiveNotifications()) {
            if (notificationTag.equals(notification.getTag())) return notification.getNotification();
        }
        return null;
    }

    private Notification awaitVisibility(String notificationTag, boolean expected) {
        long deadline = SystemClock.elapsedRealtime() + 3000;
        Notification notification = activeNotification(notificationTag);
        while ((notification != null) != expected && SystemClock.elapsedRealtime() < deadline) {
            SystemClock.sleep(30);
            notification = activeNotification(notificationTag);
        }
        assertEquals(expected, notification != null);
        return notification;
    }

    @Test public void showsReminderThenSuppressesRetryAfterDismissal() {
        deliver(payload(RECEIVED + 120_000L));
        assertNull(awaitVisibility(tag, true).getLargeIcon());
        assertEquals(new Receipt("received", null, RECEIVED, RECEIVED, null), receipts.get(0));
        assertEquals(new Receipt("shown", null, RECEIVED, RECEIVED, null), receipts.get(1));
        manager.cancel(tag, 0);
        awaitVisibility(tag, false);
        deliver(payload(RECEIVED + 120_000L));
        assertEquals(new Receipt("duplicate", null, RECEIVED, RECEIVED, RECEIVED), receipts.get(3));
        assertNull(activeNotification(tag));
    }

    @Test public void acknowledgesExpiredInvalidAndLoggedOutWithoutDisplaying() {
        deliver(payload(RECEIVED - 1));
        assertEquals("expired-or-quiet", receipts.get(1).error());
        Map<String, String> invalid = payload(RECEIVED + 120_000L);
        invalid.remove("expires_ms");
        deliver(invalid);
        assertEquals("invalid-payload", receipts.get(3).error());
        NativePushLock.suspend(context);
        deliver(payload(RECEIVED + 120_000L));
        assertEquals("locally-suspended", receipts.get(5).error());
        assertNull(activeNotification(tag));
    }

    @SdkSuppress(minSdkVersion = 28)
    @Test public void showsRankIconOnlyForResultsOneThroughSeven() {
        String resultTag = "results:" + UUID.randomUUID() + "|2026-12-09|bordeaux|rank:";
        Map<String, Integer> medals = Map.ofEntries(
            Map.entry("1", R.drawable.ei_podium_gold), Map.entry("2", R.drawable.ei_podium_silver),
            Map.entry("3", R.drawable.ei_podium_bronze),
            Map.entry("4", R.drawable.ei_rank_4), Map.entry("5", R.drawable.ei_rank_5),
            Map.entry("6", R.drawable.ei_rank_6), Map.entry("7", R.drawable.ei_rank_7),
            Map.entry("8", 0), Map.entry("9", 0), Map.entry("0", 0),
            Map.entry("DAI", 0), Map.entry("NP", 0), Map.entry("ARR", 0), Map.entry("T", 0));
        for (var result : medals.entrySet()) {
            String notificationTag = resultTag + result.getKey();
            Map<String, String> data = payload(RECEIVED + 120_000L);
            data.put("tag", notificationTag);
            deliver(data);
            Notification notification = awaitVisibility(notificationTag, true);
            assertEquals(R.drawable.ei_notification_small, notification.getSmallIcon().getResId());
            if (result.getValue() == 0) {
                assertNull(notification.getLargeIcon());
            } else {
                assertNotNull(notification.getLargeIcon());
                assertEquals(result.getValue().intValue(), notification.getLargeIcon().getResId());
            }
            manager.cancel(notificationTag, 0);
            awaitVisibility(notificationTag, false);
        }
    }
}

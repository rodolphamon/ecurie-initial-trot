package com.ecurieinitial.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import java.util.Map;

final class NativePushLock {
    private static final String STORE = "ei_native_account_lock";
    private static final String DISPLAY_STORE = "ei_native_seen";
    private static final long RETENTION_MS = 3 * 86400000L;

    record Outcome(String status, String error, Long originalShownAt) {
        static Outcome error(String reason) { return new Outcome("error", reason, null); }
    }

    private NativePushLock() {}

    static synchronized boolean isSuspended(Context ctx) {
        return ctx.getSharedPreferences(STORE, Context.MODE_PRIVATE).getBoolean("suspended", true);
    }

    static synchronized void suspend(Context ctx) {
        if (!ctx.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().putBoolean("suspended", true).commit()) {
            throw new IllegalStateException("Unable to persist native lock");
        }
        ctx.getSystemService(NotificationManager.class).cancelAll();
    }

    static synchronized void resume(Context ctx) {
        if (!ctx.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().putBoolean("suspended", false).commit()) {
            throw new IllegalStateException("Unable to persist native unlock");
        }
    }

    static synchronized Outcome postRace(Context ctx, NotificationManager manager, String tag, Notification notification, long now) {
        if (isSuspended(ctx)) return Outcome.error("locally-suspended");
        SharedPreferences displays = ctx.getSharedPreferences(DISPLAY_STORE, Context.MODE_PRIVATE);
        long previous = displays.getLong(tag, 0);
        if (previous != 0 && now - Math.abs(previous) < RETENTION_MS) {
            if (previous > 0) return new Outcome("duplicate", null, previous);
            // Le processus a pu s'arrêter après notify : la notification peut déjà avoir été montrée.
            return Outcome.error("display-uncertain");
        }
        SharedPreferences.Editor reservation = displays.edit().putLong(tag, -now);
        for (Map.Entry<String, ?> entry : displays.getAll().entrySet()) {
            if (!tag.equals(entry.getKey()) && entry.getValue() instanceof Long at && now - Math.abs(at) >= RETENTION_MS) {
                reservation.remove(entry.getKey());
            }
        }
        if (!reservation.commit()) return Outcome.error("dedupe-unavailable");
        try {
            manager.notify(tag, 0, notification);
        } catch (SecurityException denied) {
            displays.edit().remove(tag).commit();
            return Outcome.error("permission-disabled");
        } catch (RuntimeException uncertain) {
            return Outcome.error("display-uncertain");
        }
        displays.edit().putLong(tag, now).commit();
        return new Outcome("shown", null, null);
    }
}

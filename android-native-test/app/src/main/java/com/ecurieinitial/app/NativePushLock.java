package com.ecurieinitial.app;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;

final class NativePushLock {
    private static final String STORE="ei_native_account_lock";
    private NativePushLock(){}
    static synchronized boolean isSuspended(Context ctx){
        return ctx.getSharedPreferences(STORE,Context.MODE_PRIVATE).getBoolean("suspended",true);
    }
    static synchronized void suspend(Context ctx){
        if(!ctx.getSharedPreferences(STORE,Context.MODE_PRIVATE).edit().putBoolean("suspended",true).commit())
            throw new IllegalStateException("Unable to persist native lock");
        ctx.getSystemService(NotificationManager.class).cancelAll();
    }
    static synchronized void resume(Context ctx){
        if(!ctx.getSharedPreferences(STORE,Context.MODE_PRIVATE).edit().putBoolean("suspended",false).commit())
            throw new IllegalStateException("Unable to persist native unlock");
    }
    static synchronized boolean notifyIfActive(Context ctx,NotificationManager manager,String tag,Notification notification){
        if(isSuspended(ctx))return false;
        manager.notify(tag,0,notification);
        return true;
    }
}

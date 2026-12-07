package com.ecurieinitial.app;

import android.content.Context;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONObject;

// Random per-delivery capability only; no session, token, message or user data.
public class NativeReceiptWorker extends Worker {
    public NativeReceiptWorker(Context context, WorkerParameters params) { super(context,params); }
    static void report(Context context, String id, String status, String error, Long original) {
        if(id==null || !id.matches("(?i)[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"))return;
        SimpleDateFormat format=new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",Locale.ROOT);format.setTimeZone(TimeZone.getTimeZone("UTC"));
        Data.Builder data=new Data.Builder().putString("id",id).putString("status",status).putString("at",format.format(new Date()));
        if(error!=null)data.putString("error",error);
        if(original!=null)data.putString("originalShownAt",format.format(new Date(original)));
        OneTimeWorkRequest request=new OneTimeWorkRequest.Builder(NativeReceiptWorker.class)
            .setInputData(data.build()).setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build();
        WorkManager.getInstance(context).enqueueUniqueWork("ei-receipt-"+id+"-"+status,ExistingWorkPolicy.KEEP,request);
    }
    @Override public Result doWork() {
        HttpURLConnection connection=null;
        try {
            String id=getInputData().getString("id"),status=getInputData().getString("status");
            if(id==null||status==null)return Result.failure();
            JSONObject body=new JSONObject().put("id",id).put("status",status).put("at",getInputData().getString("at"))
                .put("workerVersion","native-1.0.8");
            for(String key:new String[]{"error","originalShownAt"})if(getInputData().getString(key)!=null)body.put(key,getInputData().getString(key));
            connection=(HttpURLConnection)new URL("https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/push-receipt").openConnection();
            connection.setRequestMethod("POST");connection.setConnectTimeout(5000);connection.setReadTimeout(5000);
            connection.setRequestProperty("Content-Type","application/json");connection.setDoOutput(true);
            try(java.io.OutputStream stream=connection.getOutputStream()){stream.write(body.toString().getBytes(StandardCharsets.UTF_8));}
            int code=connection.getResponseCode();
            if(code>=200&&code<300 || code==404)return Result.success();
            if(code>=400&&code<500&&code!=429)return Result.failure();
        }catch(Exception ignored){ /* No sensitive data in logs. */ }
        finally{if(connection!=null)connection.disconnect();}
        return getRunAttemptCount()<5?Result.retry():Result.failure();
    }
}

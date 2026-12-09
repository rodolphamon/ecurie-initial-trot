package com.ecurieinitial.app;

import android.content.Context;
import android.os.Build;
import android.util.Log;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.OutOfQuotaPolicy;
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
import java.util.regex.Pattern;
import org.json.JSONObject;

// Random per-delivery capability only; no session, token, message or user data.
public class NativeReceiptWorker extends Worker {
    private static final String RECEIPT_URL = "https://yeecwaaizmvrhwobukfa.supabase.co/functions/v1/push-receipt";
    private static final long RECEIPT_LIFETIME = 7 * 86400000L;
    private static final Pattern RECEIPT_ID = Pattern.compile(
        "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", Pattern.CASE_INSENSITIVE);

    public NativeReceiptWorker(Context context, WorkerParameters params) { super(context, params); }

    static void report(Context context, String id, String status, String error, long at, long receivedAt, Long original) {
        if (id == null || !RECEIPT_ID.matcher(id).matches()) return;
        Data.Builder data = new Data.Builder().putString("id", id).putString("status", status)
            .putLong("at", at).putLong("receivedAt", receivedAt);
        if (error != null) data.putString("error", error);
        if (original != null) data.putLong("originalShownAt", original);
        try {
            OneTimeWorkRequest.Builder request = new OneTimeWorkRequest.Builder(NativeReceiptWorker.class)
                .setInputData(data.build())
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build());
            // L'ACK final contient aussi l'heure de réception. Le prioriser si Android
            // rationne les tâches en arrière-plan.
            if (Build.VERSION.SDK_INT >= 31 && !"received".equals(status)) {
                request.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST);
            }
            WorkManager.getInstance(context).enqueueUniqueWork(
                "ei-receipt-" + id + "-" + status, ExistingWorkPolicy.KEEP, request.build());
        } catch (RuntimeException failure) {
            Log.w("EINativePush", "Receipt work unavailable");
        }
    }

    private static String timestamp(long millis) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(millis));
    }

    @Override public Result doWork() {
        Data data = getInputData();
        String id = data.getString("id");
        String status = data.getString("status");
        long at = data.getLong("at", 0);
        // Une mise à jour peut reprendre des tâches persistées par l'APK précédent.
        String legacyAt = data.getString("at");
        if ((at == 0 && legacyAt == null) || id == null || status == null) return Result.failure();
        if (at > 0 && System.currentTimeMillis() - at >= RECEIPT_LIFETIME) return Result.success();
        HttpURLConnection connection = null;
        try {
            long receivedAt = data.getLong("receivedAt", at);
            JSONObject body = new JSONObject().put("id", id).put("status", status)
                .put("at", at > 0 ? timestamp(at) : legacyAt)
                .put("workerVersion", at > 0 ? "native-1.0.9" : "native-1.0.8");
            if (receivedAt > 0) body.put("receivedAt", timestamp(receivedAt));
            if (data.getString("error") != null) body.put("error", data.getString("error"));
            long original = data.getLong("originalShownAt", 0);
            if (original > 0) body.put("originalShownAt", timestamp(original));
            else if (data.getString("originalShownAt") != null) body.put("originalShownAt", data.getString("originalShownAt"));
            byte[] json = body.toString().getBytes(StandardCharsets.UTF_8);
            connection = (HttpURLConnection) new URL(RECEIPT_URL).openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(5000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(json.length);
            try (java.io.OutputStream stream = connection.getOutputStream()) {
                stream.write(json);
            }
            int code = connection.getResponseCode();
            if ((code >= 200 && code < 300) || code == 404) return Result.success();
            if (code >= 400 && code < 500 && code != 408 && code != 425 && code != 429) return Result.failure();
        } catch (Exception ignored) {
            // No sensitive data in logs.
        } finally {
            if (connection != null) connection.disconnect();
        }
        return at > 0 || getRunAttemptCount() < 5 ? Result.retry() : Result.failure();
    }
}

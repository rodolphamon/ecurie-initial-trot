package com.ecurieinitial.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Toast;
import com.google.firebase.messaging.FirebaseMessaging;
import androidx.webkit.WebViewCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String HOME = "https://fiches.ecurie-initial.com/application/";
    private WebView web;
    private static final int PICK_FILE = 42;
    private ValueCallback<Uri[]> pendingFile;
    private JavaScriptReplyProxy pendingActivation;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        MessagingService.ensureChannel(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setBackgroundColor(Color.WHITE);
        layout.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                         insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        Button test = new Button(this);
        test.setText("Tester les notifications Android");
        test.setOnClickListener(v -> requestNativePush());
        layout.addView(test);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString()+" EcurieInitialNative/2 EcurieInitialNative/3");
        installNativeBridge();
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFile != null) { pendingFile.onReceiveValue(null); pendingFile = null; }
                if (view.getUrl() == null || !isInternal(Uri.parse(view.getUrl()))) { callback.onReceiveValue(null); return true; }
                pendingFile = callback;
                try {
                    Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    picker.addCategory(Intent.CATEGORY_OPENABLE);
                    picker.setType("*/*");
                    picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "video/quicktime"});
                    picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(picker, PICK_FILE);
                } catch (Exception e) {
                    pendingFile = null; callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "Sélecteur de fichiers indisponible", Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptCookie(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri uri = request.getUrl();
                if (isInternal(uri)) return false;
                if ("https".equals(uri.getScheme()) || "mailto".equals(uri.getScheme()) || "tel".equals(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (Exception e) { Toast.makeText(MainActivity.this,"Lien non disponible",Toast.LENGTH_SHORT).show(); }
                }
                return true;
            }
        });
        layout.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(layout);
        openIntent(getIntent());
    }
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);setIntent(intent);openIntent(intent);
    }
    private void openIntent(Intent intent){
        String url=intent==null?null:intent.getStringExtra("ei_url");
        web.loadUrl(url!=null&&isInternal(Uri.parse(url))?url:HOME);
    }
    // Only the first-party main frame may query native state. The token is not
    // exposed to third-party origins, logs, or a global JavaScript interface.
    private void installNativeBridge() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, "EINativePush",
            Collections.singleton("https://fiches.ecurie-initial.com"),
            (view,message,sourceOrigin,isMainFrame,reply) -> {
                if (!isMainFrame || !isInternal(sourceOrigin)) return;
                String action=message.getData();
                boolean enabled=getSystemService(NotificationManager.class).areNotificationsEnabled()
                    && (Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED);
                if ("suspend".equals(action)) {
                    NativePushLock.suspend(this);
                    // The local lock is durable even if the device has no internet.
                    FirebaseMessaging.getInstance().setAutoInitEnabled(false);
                    reply.postMessage("{\"type\":\"suspended\"}");
                } else if ("resume".equals(action)) {
                    // Called by the first-party registration page only after successful server registration.
                    if (!view.getUrl().startsWith(HOME+"notifications/android/") || !enabled
                            || !FirebaseMessaging.getInstance().isAutoInitEnabled()) {
                        reply.postMessage("{\"type\":\"error\",\"code\":\"NOT_ACTIVATED\"}");return;
                    }
                    NativePushLock.resume(this);
                    reply.postMessage("{\"type\":\"resumed\"}");
                } else if ("status".equals(action)) {
                    reply.postMessage("{\"type\":\"status\",\"enabled\":"+enabled+"}");
                } else if ("activate".equals(action)) {
                    if (pendingActivation!=null) { reply.postMessage("{\"type\":\"error\",\"code\":\"BUSY\"}"); return; }
                    pendingActivation=reply;
                    if (Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},8);
                    else finishActivation();
                } else if ("token".equals(action) && enabled && FirebaseMessaging.getInstance().isAutoInitEnabled()) {
                    FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                        if (!task.isSuccessful() || task.getResult()==null) {
                            reply.postMessage("{\"type\":\"error\",\"code\":\"TOKEN_UNAVAILABLE\"}"); return;
                        }
                        reply.postMessage("{\"type\":\"token\",\"token\":"+JSONObject.quote(task.getResult())+"}");
                    });
                } else if ("token".equals(action)) {
                    reply.postMessage("{\"type\":\"error\",\"code\":\"NOT_ACTIVATED\"}");
                }
            });
    }
    private void finishActivation(){
        JavaScriptReplyProxy reply=pendingActivation;
        pendingActivation=null;
        if(reply==null)return;
        if(!getSystemService(NotificationManager.class).areNotificationsEnabled()){
            reply.postMessage("{\"type\":\"error\",\"code\":\"PERMISSION_DENIED\"}");return;
        }
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task->{
            if(!task.isSuccessful()||task.getResult()==null) reply.postMessage("{\"type\":\"error\",\"code\":\"TOKEN_UNAVAILABLE\"}");
            else reply.postMessage("{\"type\":\"token\",\"token\":"+JSONObject.quote(task.getResult())+"}");
        });
    }
    private boolean isInternal(Uri uri) {
        return "https".equals(uri.getScheme()) && "fiches.ecurie-initial.com".equals(uri.getHost())
               && (uri.getPort() == -1 || uri.getPort() == 443);
    }
    private void requestNativePush() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7);
        } else {
            getTestToken();
        }
    }
    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if(code==8){finishActivation();return;}
        if(code == 7 && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) getTestToken();
        else if(code == 7) Toast.makeText(this,"Notifications non autorisées",Toast.LENGTH_LONG).show();
    }
    private void getTestToken() {
        if (!getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            Toast.makeText(this,"Autorise les notifications dans les paramètres Android.",Toast.LENGTH_LONG).show(); return;
        }
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful() || task.getResult() == null) {
                new AlertDialog.Builder(this).setTitle("Firebase non connecté").setMessage("Vérifie Internet et les services Google Play.").setPositiveButton("OK",null).show(); return;
            }
            String token=task.getResult();
            new AlertDialog.Builder(this).setTitle("Appareil prêt pour le test")
                .setMessage("Copie l'identifiant de test uniquement dans la console Firebase. Ne le partage pas. Ferme ensuite l'application avant l'envoi.")
                .setPositiveButton("Copier l'identifiant",(d,w)->{
                    getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Identifiant Firebase de test",token));
                }).setNegativeButton("Fermer",null).show();
        });
    }
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_FILE || pendingFile == null) return;
        ValueCallback<Uri[]> callback = pendingFile;
        pendingFile = null;
        Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;
        callback.onReceiveValue(uri != null && "content".equals(uri.getScheme()) && web.getUrl() != null && isInternal(Uri.parse(web.getUrl())) ? new Uri[]{uri} : null);
    }
    @Override protected void onDestroy() {
        if (pendingFile != null) { pendingFile.onReceiveValue(null); pendingFile = null; }
        super.onDestroy();
    }
    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}

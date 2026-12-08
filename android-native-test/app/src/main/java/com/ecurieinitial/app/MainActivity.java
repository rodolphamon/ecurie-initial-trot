package com.ecurieinitial.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.ActivityNotFoundException;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.webkit.WebViewClient;
import android.webkit.WebResourceResponse;
import androidx.webkit.WebViewAssetLoader;
import android.webkit.JsResult;
import android.webkit.JsPromptResult;
import android.webkit.MimeTypeMap;
import android.widget.EditText;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Toast;
import com.google.firebase.messaging.FirebaseMessaging;
import androidx.webkit.WebViewCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewFeature;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import java.util.Collections;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import org.json.JSONObject;

public class MainActivity extends ComponentActivity {
    private static final String HOME = "https://fiches.ecurie-initial.com/application/";
    private static final String REVIEW_HOST = WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String REVIEW_LOGIN = "https://" + REVIEW_HOST + "/application/demo-login/";
    private WebView web;
    private final boolean reviewMode = this instanceof ReviewActivity;
    private boolean isReview(Uri uri) {
        return "https".equals(uri.getScheme()) && REVIEW_HOST.equals(uri.getHost()) && uri.getPort() == -1;
    }
    private WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", Collections.emptyMap(), null);
    }
    private static final int PICK_FILE = 42;
    private ValueCallback<Uri[]> pendingFile;
    private JavaScriptReplyProxy pendingActivation;
    private String chooserUrl;
    private AlertDialog activeJsDialog;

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
        test.setVisibility(View.GONE);
        test.setText("Tester les notifications Android");
        test.setOnClickListener(v -> requestNativePush());
        layout.addView(test);
        Button review = new Button(this);
        review.setText("Accès de démonstration");
        review.setVisibility(View.GONE);
        layout.addView(review);
        review.setOnClickListener(v -> {
            if (reviewMode) {
                finish();
            } else {
                startActivity(new Intent(this, ReviewActivity.class));
            }
        });
        WebViewAssetLoader.AssetsPathHandler assets = new WebViewAssetLoader.AssetsPathHandler(this);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder().addPathHandler("/", path ->
            assets.handle("review/" + path + (path.isEmpty() || path.endsWith("/") ? "index.html" : ""))).build();
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString()+" EcurieInitialNative/2 EcurieInitialNative/3 EcurieInitialNative/4");
        if (!reviewMode) installNativeBridge();
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.getSettings().setSupportMultipleWindows(true);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                if (!trustedPage(view, url)) { result.cancel(); return true; }
                showJsDialog(new AlertDialog.Builder(MainActivity.this).setTitle("Écurie Initial").setMessage(message)
                    .setPositiveButton("OK", (d,w) -> result.confirm()).setOnCancelListener(d -> result.cancel()).create());
                return true;
            }
            @Override public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                if (!trustedPage(view, url)) { result.cancel(); return true; }
                showJsDialog(new AlertDialog.Builder(MainActivity.this).setTitle("Écurie Initial").setMessage(message)
                    .setPositiveButton("Confirmer", (d,w) -> result.confirm())
                    .setNegativeButton("Annuler", (d,w) -> result.cancel()).setOnCancelListener(d -> result.cancel()).create());
                return true;
            }
            @Override public boolean onJsPrompt(WebView view, String url, String message, String value, JsPromptResult result) {
                if (!trustedPage(view, url)) { result.cancel(); return true; }
                EditText input = new EditText(MainActivity.this); input.setText(value);
                showJsDialog(new AlertDialog.Builder(MainActivity.this).setTitle("Écurie Initial").setMessage(message).setView(input)
                    .setPositiveButton("Valider", (d,w) -> result.confirm(input.getText().toString()))
                    .setNegativeButton("Annuler", (d,w) -> result.cancel()).setOnCancelListener(d -> result.cancel()).create());
                return true;
            }
            @Override public boolean onCreateWindow(WebView view, boolean dialog, boolean userGesture, Message result) {
                if (reviewMode || !userGesture || !trustedPage(view, view.getUrl())) return false;
                // A temporary view resolves the target URL only. It has no JavaScript or native bridge.
                WebView popup = new WebView(MainActivity.this);
                popup.setWebViewClient(new WebViewClient() {
                    private boolean handled;
                    private boolean route(WebView child, String url) {
                        if (handled || "about:blank".equals(url)) return true;
                        handled = true;
                        Uri uri = Uri.parse(url);
                        if (isInternal(uri)) web.loadUrl(url); else openExternal(uri);
                        child.post(child::destroy); return true;
                    }
                    @Override public boolean shouldOverrideUrlLoading(WebView child, WebResourceRequest request) { return route(child, request.getUrl().toString()); }
                    @Override public void onPageStarted(WebView child, String url, android.graphics.Bitmap icon) { route(child, url); }
                });
                ((WebView.WebViewTransport)result.obj).setWebView(popup); result.sendToTarget(); return true;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFile != null) { pendingFile.onReceiveValue(null); pendingFile = null; }
                if (view.getUrl() == null || !(reviewMode ? isReview(Uri.parse(view.getUrl())) : isInternal(Uri.parse(view.getUrl())))) { callback.onReceiveValue(null); return true; }
                pendingFile = callback;
                chooserUrl = view.getUrl();
                try {
                    Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    picker.addCategory(Intent.CATEGORY_OPENABLE);
                    picker.setType("*/*");
                    String[] types = acceptedTypes(params.getAcceptTypes());
                    if (types.length == 1) picker.setType(types[0]);
                    else if (types.length > 1) picker.putExtra(Intent.EXTRA_MIME_TYPES, types);
                    picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(picker, PICK_FILE);
                } catch (Exception e) {
                    pendingFile = null; chooserUrl = null; callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "Sélecteur de fichiers indisponible", Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptCookie(true);
        web.setDownloadListener((url, agent, disposition, mime, size) -> { if (!reviewMode) openExternal(Uri.parse(url)); });
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isReview(uri)) {
                    if (!reviewMode) return blocked();
                    WebResourceResponse result = loader.shouldInterceptRequest(uri);
                    return result != null ? result : blocked();
                }
                if (reviewMode && (!"https".equals(uri.getScheme()) ||
                    !("qbccfthueeueisvlmjpr.supabase.co".equals(uri.getHost()) || "cdn.jsdelivr.net".equals(uri.getHost())))) return blocked();
                return null;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (reviewMode) return !isReview(request.getUrl());
                if (isReview(request.getUrl())) return true;
                if (!request.isForMainFrame()) return !"https".equals(request.getUrl().getScheme());
                Uri uri = request.getUrl();
                if (isInternal(uri)) return false;
                openExternal(uri);
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                boolean login = isInternal(Uri.parse(url)) && "/application/connexion/".equals(Uri.parse(url).getPath());
                review.setVisibility(login || reviewMode ? View.VISIBLE : View.GONE);
                review.setText(reviewMode ? "Quitter la démonstration" : "Accès de démonstration");
                test.setVisibility(url.startsWith(HOME+"administration/test-android/") ? View.VISIBLE : View.GONE);
            }
        });
        layout.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(layout);
        getOnBackPressedDispatcher().addCallback(this,new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { navigateBack(); }
        });
        if (state == null || web.restoreState(state) == null) openIntent(getIntent());
        android.content.pm.PackageInfo engine = WebViewCompat.getCurrentWebViewPackage(this);
        if (engine != null) try {
            if (Integer.parseInt(engine.versionName.split("\\.")[0]) < 110)
                new AlertDialog.Builder(this).setTitle("Mettre à jour Android System WebView")
                    .setMessage("Le navigateur intégré de ce téléphone est trop ancien pour faire fonctionner tous les boutons. Mettez à jour Android System WebView dans Google Play.")
                    .setPositiveButton("Ouvrir Google Play",(d,w)->openExternal(Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview")))
                    .setNegativeButton("Plus tard",null).show();
        } catch (NumberFormatException ignored) {}
    }
    @Override public void onNewIntent(Intent intent){
        super.onNewIntent(intent);setIntent(intent);openIntent(intent);
    }
    private void openIntent(Intent intent){
        if (reviewMode) { web.loadUrl(REVIEW_LOGIN); return; }
        String url=intent==null?null:intent.getStringExtra("ei_url");
        web.loadUrl(url!=null&&isInternal(Uri.parse(url))?url:HOME);
    }
    // Only the first-party main frame may query native state. The token is not
    // exposed to third-party origins, logs, or a global JavaScript interface.
    private void installNativeBridge() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(web, "EINativeActions",
            Collections.singleton("https://fiches.ecurie-initial.com"),
            (view,message,sourceOrigin,isMainFrame,reply) -> {
                if (!isMainFrame || !isInternal(sourceOrigin) || !trustedPage(view,view.getUrl())) return;
                try {
                    JSONObject request = new JSONObject(message.getData());
                    String id = request.optString("id"), text = request.optString("text");
                    if (!"copy".equals(request.optString("action")) || id.length() > 80 || text.length() > 200000) return;
                    getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Écurie Initial",text));
                    reply.postMessage(new JSONObject().put("id",id).put("ok",true).toString());
                } catch (Exception ignored) { /* No content or tokens in logs. */ }
            });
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
                        if(isFinishing()||isDestroyed())return;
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
            if(isFinishing()||isDestroyed())return;
            if(!task.isSuccessful()||task.getResult()==null) reply.postMessage("{\"type\":\"error\",\"code\":\"TOKEN_UNAVAILABLE\"}");
            else reply.postMessage("{\"type\":\"token\",\"token\":"+JSONObject.quote(task.getResult())+"}");
        });
    }
    private boolean isInternal(Uri uri) {
        return "https".equals(uri.getScheme()) && "fiches.ecurie-initial.com".equals(uri.getHost())
               && (uri.getPort() == -1 || uri.getPort() == 443);
    }
    private boolean trustedPage(WebView view, String url) {
        return url != null && view.getUrl() != null && (reviewMode ? isReview(Uri.parse(url)) && isReview(Uri.parse(view.getUrl())) : isInternal(Uri.parse(url)) && isInternal(Uri.parse(view.getUrl())));
    }
    private void showJsDialog(AlertDialog dialog) {
        if(activeJsDialog!=null)activeJsDialog.cancel();
        activeJsDialog=dialog;
        dialog.setOnDismissListener(d->{if(activeJsDialog==dialog)activeJsDialog=null;});
        dialog.show();
    }
    static String[] acceptedTypes(String[] raw) {
        LinkedHashSet<String> types = new LinkedHashSet<>();
        if (raw != null) for (String item : raw) if (item != null) for (String value : item.split(",")) {
            String type = value.trim().toLowerCase(java.util.Locale.ROOT);
            if (type.startsWith(".")) type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.substring(1));
            if (type != null && type.matches("(?:[a-z0-9!#$&^_.+-]+|\\*)/(?:[a-z0-9!#$&^_.+-]+|\\*)")) types.add(type);
        }
        if (types.contains("*/*")) return new String[]{"*/*"};
        return types.toArray(new String[0]);
    }
    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equals("https") || scheme.equals("http") || scheme.equals("mailto")
                || scheme.equals("tel") || scheme.equals("sms") || scheme.equals("smsto") || scheme.equals("whatsapp"))) {
            Toast.makeText(this,"Ce lien ne peut pas être ouvert sur cet appareil.",Toast.LENGTH_LONG).show(); return;
        }
        try { startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(this,"Aucune application disponible pour ouvrir ce lien.",Toast.LENGTH_LONG).show();
        }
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
                        if(isFinishing()||isDestroyed())return;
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
    @Override public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_FILE || pendingFile == null) return;
        ValueCallback<Uri[]> callback = pendingFile;
        pendingFile = null;
        String original = chooserUrl; chooserUrl = null;
        ArrayList<Uri> files = new ArrayList<>();
        if (resultCode == RESULT_OK && data != null && original != null && original.equals(web.getUrl()) && trustedPage(web,original)) {
            if (data.getClipData() != null) for (int i=0; i<data.getClipData().getItemCount() && i<20; i++) files.add(data.getClipData().getItemAt(i).getUri());
            else if (data.getData() != null) files.add(data.getData());
        }
        for (Uri uri : files) if (uri == null || !"content".equals(uri.getScheme())) { files.clear(); break; }
        callback.onReceiveValue(files.isEmpty() ? null : files.toArray(new Uri[0]));
    }
    @Override public void onPause() { CookieManager.getInstance().flush(); super.onPause(); }
    @Override public void onSaveInstanceState(Bundle state) { web.saveState(state); super.onSaveInstanceState(state); }
    @Override public void onDestroy() {
        if (pendingFile != null) { pendingFile.onReceiveValue(null); pendingFile = null; }
        if(activeJsDialog!=null)activeJsDialog.cancel();
        pendingActivation=null;
        if(web!=null){
            if(web.getParent() instanceof android.view.ViewGroup)((android.view.ViewGroup)web.getParent()).removeView(web);
            web.destroy();web=null;
        }
        super.onDestroy();
    }
    private void navigateBack() { if (web != null && web.canGoBack()) web.goBack(); else finish(); }
}

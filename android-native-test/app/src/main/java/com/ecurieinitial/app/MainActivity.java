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
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.Toast;
import com.google.firebase.messaging.FirebaseMessaging;

public class MainActivity extends Activity {
    private static final String HOME = "https://fiches.ecurie-initial.com/application/";
    private WebView web;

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
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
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
        web.loadUrl(HOME);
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
    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}

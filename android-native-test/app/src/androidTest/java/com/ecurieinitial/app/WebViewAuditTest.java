package com.ecurieinitial.app;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.MotionEvent;
import org.json.JSONArray;
import org.json.JSONObject;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class WebViewAuditTest {
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private ActivityScenario<MainActivity> scenario;
    private WebView web;
    private final java.util.Map<String,String> fixturePages=new java.util.concurrent.ConcurrentHashMap<>();
    private static final String ORIGIN="https://fiches.ecurie-initial.com/application/audit-fixture/";
    @Before public void start() {
        Intent start=new Intent(instrumentation.getTargetContext(),MainActivity.class).putExtra("ei_url",ORIGIN+"?startup=1");
        scenario=ActivityScenario.launch(start);
        scenario.onActivity(a -> {
            web=findWeb(a.getWindow().getDecorView());
            WebViewClient production=web.getWebViewClient();
            web.setWebViewClient(new WebViewClient(){
                @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                    String html=fixturePages.get(request.getUrl().toString());
                    if(request.isForMainFrame() && html!=null)
                        return new WebResourceResponse("text/html","UTF-8",new ByteArrayInputStream(html.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
                    return production.shouldInterceptRequest(view,request);
                }
                @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return production.shouldOverrideUrlLoading(view,request);}
                @Override public void onPageFinished(WebView view,String url){production.onPageFinished(view,url);}
            });
        });
    }
    @After public void close() { scenario.close(); }
    private WebView findWeb(View view) {
        if(view instanceof WebView)return (WebView)view;
        if(view instanceof ViewGroup)for(int i=0;i<((ViewGroup)view).getChildCount();i++){WebView found=findWeb(((ViewGroup)view).getChildAt(i));if(found!=null)return found;}
        return null;
    }
    private String evaluate(String code) throws Exception {
        CountDownLatch latch=new CountDownLatch(1);AtomicReference<String> result=new AtomicReference<>();
        instrumentation.runOnMainSync(() -> web.evaluateJavascript(code,v->{result.set(v);latch.countDown();}));
        assertTrue("JavaScript callback timed out",latch.await(10,TimeUnit.SECONDS));return result.get();
    }
    private void waitFor(String expression,String expected) throws Exception {
        long end=SystemClock.elapsedRealtime()+10000;
        while(SystemClock.elapsedRealtime()<end){if(expected.equals(evaluate(expression)))return;SystemClock.sleep(100);}
        assertEquals(expression,expected,evaluate(expression));
    }
    private String fixture(String origin,String html) throws Exception {
        String marker=Long.toString(System.nanoTime());
        String url=origin+(origin.contains("?")?"&":"?")+"audit_fixture="+marker;
        String document="<!doctype html><meta name='viewport' content='width=device-width,initial-scale=1'><body>"+html+"<div id='ready'>fixture</div><script>window.auditFixture='"+marker+"';</script>";
        fixturePages.put(url,document);
        instrumentation.runOnMainSync(()->{
            web.stopLoading();
            if(origin.startsWith("https://fiches.ecurie-initial.com/"))web.loadUrl(url);
            else web.loadDataWithBaseURL(url,document,"text/html","UTF-8",null);
        });
        waitFor("window.auditFixture","\""+marker+"\"");
        waitFor("document.readyState","\"complete\"");
        return url;
    }
    private void clickText(String text) throws Exception {
        long end=SystemClock.elapsedRealtime()+10000;
        while(SystemClock.elapsedRealtime()<end){
            AccessibilityNodeInfo root=instrumentation.getUiAutomation().getRootInActiveWindow();
            if(root!=null)for(AccessibilityNodeInfo node:root.findAccessibilityNodeInfosByText(text))if(node.isClickable()&&node.performAction(AccessibilityNodeInfo.ACTION_CLICK))return;
            SystemClock.sleep(100);
        }
        fail("Visible action missing: "+text);
    }
    private void tapFile() throws Exception {
        String encoded=evaluate("JSON.stringify((()=>{const r=document.getElementById('file').getBoundingClientRect();return [(r.left+Math.min(30,r.width/2))*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio]})())");
        JSONArray point=new JSONArray(new JSONArray("["+encoded+"]").getString(0));
        int[] location=new int[2];instrumentation.runOnMainSync(()->web.getLocationOnScreen(location));
        float x=location[0]+(float)point.getDouble(0), y=location[1]+(float)point.getDouble(1);
        long now=SystemClock.uptimeMillis();
        instrumentation.sendPointerSync(MotionEvent.obtain(now,now,MotionEvent.ACTION_DOWN,x,y,0));
        instrumentation.sendPointerSync(MotionEvent.obtain(now,now+80,MotionEvent.ACTION_UP,x,y,0));
    }
    @Test public void capturePublicStoreScreens() throws Exception {
        org.junit.Assume.assumeTrue("Run only in the store screenshot job",
            "true".equals(InstrumentationRegistry.getArguments().getString("eiStoreScreens")));
        capturePublicScreen("https://fiches.ecurie-initial.com/application/", "En ce moment", "accueil");
        capturePublicScreen("https://fiches.ecurie-initial.com/engagements/", "Engagements", "engagements");
    }

    private void capturePublicScreen(String url, String visibleText, String name) throws Exception {
        instrumentation.runOnMainSync(() -> web.loadUrl(url));
        long end = SystemClock.elapsedRealtime() + 30000;
        String expression = "location.href === " + JSONObject.quote(url)
            + " && document.readyState === 'complete' && document.body.innerText.includes("
            + JSONObject.quote(visibleText) + ")";
        while (SystemClock.elapsedRealtime() < end && !"true".equals(evaluate(expression))) {
            SystemClock.sleep(200);
        }
        assertEquals("Public application page failed to load: " + name, "true", evaluate(expression));
        instrumentation.waitForIdleSync();
        android.graphics.Bitmap screenshot = instrumentation.getUiAutomation().takeScreenshot();
        assertNotNull(screenshot);
        try (java.io.FileOutputStream file = instrumentation.getTargetContext()
                .openFileOutput("store-" + name + ".png", Context.MODE_PRIVATE)) {
            assertTrue(screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, file));
        } finally {
            screenshot.recycle();
        }
        // Copy before Gradle removes the test APK and its private files.
        String fileName = "store-" + name + ".png";
        try (java.io.InputStream result = new android.os.ParcelFileDescriptor.AutoCloseInputStream(
                instrumentation.getUiAutomation().executeShellCommand(
                    "sh -c 'run-as com.ecurieinitial.app cat files/" + fileName
                    + " > /data/local/tmp/" + fileName + "'"))) {
            assertEquals("Unexpected output copying capture", -1, result.read());
        }
    }

    @Test public void confirmationsAcceptAndCancel() throws Exception {
        fixture(ORIGIN,"");
        evaluate("setTimeout(()=>window.answer=confirm('Invitation audit'),0);true");clickText("Confirmer");waitFor("window.answer","true");
        evaluate("setTimeout(()=>window.answer=confirm('Suspendre audit'),0);true");clickText("Annuler");waitFor("window.answer","false");
        evaluate("setTimeout(()=>{alert('Information audit');window.alertDone=true},0);true");clickText("OK");waitFor("window.alertDone","true");
    }
    @Test public void clipboardAndOriginIsolation() throws Exception {
        fixture(ORIGIN,"");
        waitFor("typeof EINativeActions","\"object\"");
        evaluate("EINativeActions.onmessage=e=>window.copied=JSON.parse(e.data).ok;EINativeActions.postMessage(JSON.stringify({id:'audit-copy',action:'copy',text:'EI audit clipboard'}));true");
        waitFor("window.copied","true");
        scenario.onActivity(a->assertEquals("EI audit clipboard",a.getSystemService(ClipboardManager.class).getPrimaryClip().getItemAt(0).getText().toString()));
        fixture("https://example.org/","");waitFor("typeof EINativeActions","\"undefined\"");waitFor("typeof EINativePush","\"undefined\"");
    }
    @Test public void chooserCancellationThenReadableDocument() throws Exception {
        fixture(ORIGIN,"<form id='upload'><input id='file' name='media' type='file' accept='application/pdf'></form><script>file.onchange=async()=>window.fileText=await new FormData(upload).get('media').text()</script>");
        IntentFilter filter=new IntentFilter(Intent.ACTION_OPEN_DOCUMENT);filter.addDataType("application/pdf");
        filter.addCategory(Intent.CATEGORY_OPENABLE);
        Instrumentation.ActivityMonitor cancel=instrumentation.addMonitor(filter,new Instrumentation.ActivityResult(Activity.RESULT_CANCELED,null),true);
        tapFile();
        long end=SystemClock.elapsedRealtime()+10000;while(cancel.getHits()==0&&SystemClock.elapsedRealtime()<end)SystemClock.sleep(100);
        assertEquals(1,cancel.getHits());instrumentation.removeMonitor(cancel);waitFor("file.files.length","0");
        Intent result=new Intent().setData(Uri.parse("content://com.ecurieinitial.app.test.files/fixture.pdf")).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Instrumentation.ActivityMonitor success=instrumentation.addMonitor(filter,new Instrumentation.ActivityResult(Activity.RESULT_OK,result),true);
        tapFile();waitFor("window.fileText","\"EI audit upload\"");assertEquals(1,success.getHits());instrumentation.removeMonitor(success);
    }
    @Test public void mailIntentAndCacheSettings() throws Exception {
        fixture(ORIGIN,"<a href='mailto:audit@example.org' id='mail'>E-mail audit</a>");
        IntentFilter filter=new IntentFilter(Intent.ACTION_VIEW);filter.addDataScheme("mailto");
        filter.addCategory(Intent.CATEGORY_BROWSABLE);
        Instrumentation.ActivityMonitor monitor=instrumentation.addMonitor(filter,new Instrumentation.ActivityResult(0,null),true);
        evaluate("mail.click();true");long end=SystemClock.elapsedRealtime()+10000;while(monitor.getHits()==0&&SystemClock.elapsedRealtime()<end)SystemClock.sleep(100);
        assertEquals(1,monitor.getHits());instrumentation.removeMonitor(monitor);
        scenario.onActivity(a->{assertFalse(web.getSettings().getAllowFileAccess());assertTrue(web.getSettings().getDomStorageEnabled());assertEquals(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW,web.getSettings().getMixedContentMode());});
    }
    @Test public void mimeTypesFollowEachInput() {
        scenario.onActivity(a->{
            assertArrayEquals(new String[]{"application/pdf"},MainActivity.acceptedTypes(new String[]{".pdf"}));
            assertArrayEquals(new String[]{"image/*","video/mp4","audio/*"},MainActivity.acceptedTypes(new String[]{"image/*,video/mp4","audio/*"}));
            assertArrayEquals(new String[]{"*/*"},MainActivity.acceptedTypes(new String[]{"image/jpeg","*/*"}));
            assertArrayEquals(new String[0],MainActivity.acceptedTypes(new String[]{"bad type","javascript:foo"}));
        });
    }
    @Test public void backNavigatesInsideWebView() throws Exception {
        String first=fixture(ORIGIN,"");fixture(ORIGIN+"?second","");
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        waitFor("location.href","\""+first+"\"");
    }
    @Test public void localLogoutLockSurvivesRecreation() {
        scenario.onActivity(a->{NativePushLock.resume(a);assertFalse(NativePushLock.isSuspended(a));NativePushLock.suspend(a);assertTrue(NativePushLock.isSuspended(a));});
        scenario.recreate();
        scenario.onActivity(a->assertTrue(NativePushLock.isSuspended(a)));
    }
}

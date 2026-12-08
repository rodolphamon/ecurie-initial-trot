package com.ecurieinitial.app;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Button;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class ReviewLoginTest {
    private final Instrumentation device = InstrumentationRegistry.getInstrumentation();
    private WebView web;

    private <T extends View> T find(View root, Class<T> type, String label) {
        if (type.isInstance(root) && (label == null || root instanceof Button && label.contentEquals(((Button)root).getText()))) return type.cast(root);
        if (root instanceof ViewGroup) {
            ViewGroup group = (ViewGroup)root;
            for (int i=0; i<group.getChildCount(); i++) {
                T result = find(group.getChildAt(i),type,label);
                if (result != null) return result;
            }
        }
        return null;
    }
    private String js(String expression) throws Exception {
        AtomicReference<String> value = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        device.runOnMainSync(() -> web.evaluateJavascript(expression, result -> {value.set(result); done.countDown();}));
        assertTrue(done.await(10,TimeUnit.SECONDS));
        return value.get();
    }
    private void expect(String condition, String label) throws Exception {
        long end = SystemClock.elapsedRealtime()+60000;
        do {
            if ("true".equals(js(condition))) return;
            SystemClock.sleep(300);
        } while (SystemClock.elapsedRealtime()<end);
        fail(label + " — page " + js("location.pathname") + " — " + js("document.querySelector('[role=status]')?.textContent"));
    }
    @Test public void reviewMemberCanOpenHorseAndTribune() throws Exception {
        String password = InstrumentationRegistry.getArguments().getString("reviewPassword");
        org.junit.Assume.assumeTrue("Run in dedicated review job",password!=null);
        Intent intent = new Intent(device.getTargetContext(), MainActivity.class)
                .putExtra("ei_url","https://fiches.ecurie-initial.com/application/connexion/");
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(intent)) {
            android.app.Instrumentation.ActivityMonitor monitor = device.addMonitor(ReviewActivity.class.getName(),null,false);
            long end = SystemClock.elapsedRealtime()+60000;
            java.util.concurrent.atomic.AtomicBoolean opened = new java.util.concurrent.atomic.AtomicBoolean();
            while (!opened.get() && SystemClock.elapsedRealtime()<end) {
                app.onActivity(a -> {
                    Button b = find(a.getWindow().getDecorView(),Button.class,"Accès de démonstration");
                    if (b!=null && b.isShown()) opened.set(b.performClick());
                });
                if (!opened.get()) SystemClock.sleep(300);
            }
            assertTrue("Review entry available on normal sign-in screen",opened.get());
            android.app.Activity review = monitor.waitForActivityWithTimeout(15000);
            device.removeMonitor(monitor);
            assertNotNull(review);
            device.runOnMainSync(() -> web=find(review.getWindow().getDecorView(),WebView.class,null));
            expect("document.readyState==='complete' && !!document.querySelector('#password')","Demo login");
            assertEquals("true",js("typeof EINativePush==='undefined'"));
            js("document.querySelector('#email').value='google-play-review@example.invalid';document.querySelector('#password').value="+JSONObject.quote(password)+";document.querySelector('form').requestSubmit(); void 0");
            expect("location.pathname==='/application/mes-chevaux/' && document.querySelector('#horse-count')?.textContent==='1' && document.body.innerText.includes('Cheval de démonstration')","Synthetic horse");
            assertEquals("false",js("document.body.innerText.includes('Autre cheval fictif')"));
            js("document.querySelector('a[href=\"../tribune/\"]').click(); void 0");
            expect("location.pathname==='/application/tribune/' && document.body.innerText.includes('Bienvenue dans la Tribune de démonstration.')","Isolated Tribune");
            js("history.back(); void 0");
            expect("!!document.querySelector('#review-links:not([hidden])')","Review navigation");
            js("document.querySelector('#review-links a').click(); void 0");
            expect("document.body.innerText.includes('Votre accès professionnel est actif') && document.querySelector('#horse')?.textContent.includes('Cheval de démonstration')","Trainer workspace");
            js("history.back(); void 0");
            expect("!!document.querySelector('#review-links:not([hidden])')","Return to review navigation");
            js("document.querySelector('#review-links a:last-child').click(); void 0");
            expect("document.querySelector('#teamInboxDialog')?.open && document.body.innerText.includes('Bienvenue dans votre messagerie de démonstration.')","Private inbox");
            device.runOnMainSync(review::finish);
        }
    }
}

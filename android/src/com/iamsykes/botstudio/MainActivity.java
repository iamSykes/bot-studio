package com.iamsykes.botstudio;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.Locale;

/** Shows Bot Studio from the PC on the whole screen, and asks for the PC's address when it cannot be reached. */
public class MainActivity extends Activity {
    private static final int PAGE = 0xFF151516, WELL = 0xFF0B0B0C, FG = 0xFFEDEDED, SOFT = 0xFFABABB0, BAD = 0xFFF0716A;
    private static final String TAILSCALE = "com.tailscale.ipn";

    private SharedPreferences saved;
    private FrameLayout root;
    private WebView web;
    private LinearLayout setup;
    private EditText address;
    private TextView message;
    private Button connect;
    private boolean failed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        saved = getSharedPreferences("app", MODE_PRIVATE);
        getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        root.setBackgroundColor(PAGE);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            // Only the camera hole, visible bars and the keyboard take room. Everything else is the dashboard.
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });
        makeWeb();
        makeSetup();
        setContentView(root);
        bars();
        getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        String host = saved.getString("host", "");
        if (host.isEmpty()) ask(""); else open(host);
    }

    private int dp(float n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    /** The open Fold uses every pixel. Swipe from an edge to see the clock and the navigation buttons. */
    private void bars() {
        WindowInsetsController c = getWindow().getInsetsController();
        if (c == null) return;
        c.setSystemBarsAppearance(0, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (getResources().getConfiguration().smallestScreenWidthDp >= 600 && setup.getVisibility() != View.VISIBLE) c.hide(WindowInsets.Type.systemBars());
        else c.show(WindowInsets.Type.systemBars());
    }

    @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); bars(); }
    @Override public void onWindowFocusChanged(boolean focus) { super.onWindowFocusChanged(focus); if (focus) bars(); }

    @SuppressLint("SetJavaScriptEnabled")
    private void makeWeb() {
        web = new WebView(this);
        web.setBackgroundColor(PAGE);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("http".equals(u.getScheme()) && saved.getString("host", "").equals(u.getAuthority())) return false;
                if ("https".equals(u.getScheme())) try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (RuntimeException ignored) { }
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) fail("Your PC did not answer. Check that Tailscale is connected on this phone, and that Bot Studio is running on the PC.");
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
                if (r.isForMainFrame()) fail(e.getStatusCode() == 403 ? "This phone uses a different Tailscale account from the PC. Sign in to the same one." : e.getStatusCode() == 502 ? "Your PC is on, but Bot Studio is not running." : "The PC answered with an error (" + e.getStatusCode() + ").");
            }
            @Override public void onPageFinished(WebView v, String url) {
                if (failed) return;
                setup.setVisibility(View.GONE);
                web.setVisibility(View.VISIBLE);
                web.clearHistory();
                bars();
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    }

    private void fail(String why) { failed = true; ask(why); }

    private void open(String host) {
        failed = false;
        message.setTextColor(SOFT);
        message.setText("Connecting\u2026");
        connect.setEnabled(false);
        web.loadUrl("http://" + host + "/");
    }

    private void ask(String why) {
        web.setVisibility(View.INVISIBLE);
        setup.setVisibility(View.VISIBLE);
        connect.setEnabled(true);
        message.setTextColor(BAD);
        message.setText(why);
        bars();
    }

    /** Accepts only names and addresses that exist inside Tailscale, so nothing is ever sent over the open network. */
    static String clean(String typed) {
        String h = typed.trim().toLowerCase(Locale.ROOT).replaceFirst("^https?://", "").replaceFirst("/.*$", "");
        if (h.matches("[a-z0-9-]+(\\.[a-z0-9-]+)*\\.ts\\.net")) return h;
        if (h.matches("100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}")) return h;
        return null;
    }

    private void submit() {
        String host = clean(address.getText().toString());
        if (host == null) { ask("Type the whole address from Settings on the PC. It ends in .ts.net"); return; }
        saved.edit().putString("host", host).apply();
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
        open(host);
    }

    private TextView text(String s, float size, int color) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextColor(color); t.setLineSpacing(0, 1.2f);
        return t;
    }
    private GradientDrawable box(int color) { GradientDrawable d = new GradientDrawable(); d.setColor(color); d.setCornerRadius(dp(10)); return d; }
    private Button button(String label, int back, int ink, Runnable go) {
        Button b = new Button(this);
        b.setText(label); b.setAllCaps(false); b.setTextSize(16); b.setTextColor(ink); b.setBackground(box(back)); b.setStateListAnimator(null);
        b.setOnClickListener(v -> go.run());
        return b;
    }
    private void add(View v, int height, int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, height);
        p.topMargin = dp(top);
        setup.addView(v, p);
    }

    private void makeSetup() {
        setup = new LinearLayout(this) {
            @Override protected void onMeasure(int w, int h) { super.onMeasure(MeasureSpec.makeMeasureSpec(Math.min(MeasureSpec.getSize(w), dp(420)), MeasureSpec.EXACTLY), h); }
        };
        setup.setOrientation(LinearLayout.VERTICAL);
        setup.setPadding(dp(24), dp(24), dp(24), dp(24));
        add(text("Bot Studio", 24, FG), -2, 0);
        add(text("Your phone reaches the PC through Tailscale. Sign in there with the same account as on the PC.", 15, SOFT), -2, 8);
        add(button("Open Tailscale", 0xFF242426, FG, this::tailscale), dp(48), 20);
        TextView label = text("Address of your PC", 15, SOFT);
        add(label, -2, 24);
        address = new EditText(this);
        address.setId(View.generateViewId());
        label.setLabelFor(address.getId());
        address.setHint("bot-studio.example.ts.net");
        address.setHintTextColor(0xFF8C8C92);
        address.setTextColor(FG);
        address.setTextSize(16);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        address.setBackground(box(WELL));
        address.setPadding(dp(14), 0, dp(14), 0);
        String known = saved.getString("host", "");
        address.setText(known.isEmpty() ? getString(R.string.pc_address) : known);
        address.setOnEditorActionListener((v, id, e) -> { if (id == EditorInfo.IME_ACTION_GO || (e != null && e.getKeyCode() == KeyEvent.KEYCODE_ENTER)) { submit(); return true; } return false; });
        add(address, dp(52), 6);
        connect = button("Connect", FG, 0xFF151516, this::submit);
        add(connect, dp(52), 12);
        message = text("", 14, SOFT);
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(message, -2, 12);
        root.addView(setup, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
    }

    private void tailscale() {
        Intent i = getPackageManager().getLaunchIntentForPackage(TAILSCALE);
        if (i == null) i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + TAILSCALE));
        try { startActivity(i); } catch (RuntimeException e) { ask("Install Tailscale from the Play Store."); }
    }

    /** Back closes the detail or settings on the page first, then leaves the app. */
    private void back() {
        if (setup.getVisibility() == View.VISIBLE) { moveTaskToBack(true); return; }
        web.evaluateJavascript("window.studioBack ? window.studioBack() : false", handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }

    @Override protected void onStart() { super.onStart(); web.onResume(); if (failed && !saved.getString("host", "").isEmpty()) open(saved.getString("host", "")); }
    @Override protected void onStop() { web.onPause(); CookieManager.getInstance().flush(); super.onStop(); }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}

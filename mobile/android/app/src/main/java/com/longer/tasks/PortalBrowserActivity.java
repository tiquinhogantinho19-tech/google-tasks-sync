package com.longer.tasks;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayOutputStream;
import java.net.MalformedURLException;
import java.net.URL;
import org.json.JSONObject;
import org.json.JSONTokener;

public class PortalBrowserActivity extends AppCompatActivity {
    public static final String EXTRA_URL = "portal_start_url";
    public static final String EXTRA_AUTO_EXTRACT = "portal_auto_extract";

    // In-memory handoff avoids Android Binder 1MB TransactionTooLargeException on big timetable HTML
    private static volatile String pendingResultJson = null;

    public static String consumePendingResultJson() {
        String out = pendingResultJson;
        pendingResultJson = null;
        return out;
    }

    private static final String DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    // Same-origin frames only. Keep the timetable grid, never pass form values or links to the app.
    private static final String EXTRACT_JS = """
        (function () {
          var tables = [], text = [], frames = 0, login = false, remaining = 1000000;
          function stripQueries(s) {
            return s.replace(/(https?:[/][/][^\\s?#]+)[?#]\\S*/gi, '$1');
          }
          function walk(doc, depth) {
            if (!doc || depth > 4 || login || remaining < 0) return;
            frames++;
            var fields = doc.querySelectorAll('input[type=password], input[autocomplete=one-time-code]');
            for (var i = 0; i < fields.length; i++) {
              if (fields[i].getClientRects().length && doc.defaultView.getComputedStyle(fields[i]).visibility !== 'hidden') {
                login = true;
                return;
              }
            }
            var list = doc.querySelectorAll('table');
            for (var t = 0; t < list.length; t++) {
              var table = list[t];
              if (!table.getClientRects().length || doc.defaultView.getComputedStyle(table).visibility === 'hidden') continue;
              var parent = table.parentElement;
              while (parent && parent.tagName !== 'TABLE') parent = parent.parentElement;
              if (parent) continue;
              var copy = table.cloneNode(true);
              var skip = copy.querySelectorAll('input, textarea, select, button, script, style, template, noscript, iframe, object, embed, img, svg');
              for (var k = 0; k < skip.length; k++) skip[k].remove();
              var nodes = [copy].concat(Array.prototype.slice.call(copy.querySelectorAll('*')));
              for (var j = 0; j < nodes.length; j++) {
                var node = nodes[j];
                if (node.hidden || node.getAttribute('aria-hidden') === 'true' || node.classList.contains('sr-only') ||
                    (node.style && (node.style.display === 'none' || node.style.visibility === 'hidden'))) {
                  // Retain empty cells so the following weekdays keep their column indexes.
                  if (node.tagName === 'TD' || node.tagName === 'TH') node.textContent = '';
                  else { node.remove(); continue; }
                }
                for (var a = node.attributes.length - 1; a >= 0; a--) {
                  var key = node.attributes[a].name;
                  if (!/^(id|class|title|rowspan|colspan)$/.test(key)) node.removeAttribute(key);
                }
              }
              if (!copy.textContent.trim()) continue;
              var html = copy.outerHTML;
              remaining -= html.length;
              if (remaining < 0) return;
              tables.push(html);
            }
            if (doc.body) text.push((doc.body.innerText || '').trim().slice(0, 30000));
            var nested = doc.querySelectorAll('iframe,frame');
            for (var n = 0; n < nested.length; n++) {
              if (!nested[n].getClientRects().length) continue;
              try { walk(nested[n].contentDocument, depth + 1); } catch (e) {}
            }
          }
          walk(document, 0);
          if (login) return JSON.stringify({ login: true });
          if (remaining < 0) return JSON.stringify({ tooLarge: true });
          return JSON.stringify({
            title: stripQueries(document.title).slice(0, 120), frameCount: frames, tableCount: tables.length,
            tablesHtml: tables.join('\\n'), text: stripQueries(text.join('\\n\\n').slice(0, 55000))
          });
        })()
        """;

    private static final String DETECT_TIMETABLE_JS = """
        (function () {
          var login = false;
          var appOnly = false;
          var tableReady = false;
          var cardHits = 0;
          var weekHits = 0;
          var titleHint = /课表|课程表|分享课表|我的课程|学期课表|schedule|timetable/i.test(document.title || '');
          var appOnlyRe = /获取\\s*TOKEN\\s*(?:为空|失败)|TOKEN\\s*(?:为空|失败|无效|过期)|仅支持.{0,10}客户端|请在.{0,10}(?:APP|客户端|微信|钉钉|学习通).{0,6}打开/i;
          var dayTokens = ['周一','周二','周三','周四','周五','周六','周日','周天','星期一','星期二','星期三','星期四','星期五','星期六','星期日','星期天'];
          var cardScheduleRe = /(?:星期|周)[一二三四五六日天]\\s*(?:第?\\s*\\d{1,2}\\s*[-~～—–至到]\\s*\\d{1,2}\\s*节|\\d{1,2}\\s*[:：]\\s*\\d{2}\\s*[-~～]\\s*\\d{1,2}\\s*[:：]\\s*\\d{2})/g;
          var weekRangeRe = /\\d{1,2}\\s*[-~～至到]\\s*\\d{1,2}\\s*周|第\\s*\\d{1,2}\\s*周|[（(][单双]周?[）)]/g;
          var periodRe = /第?\\s*\\d{1,2}\\s*[-~～]\\s*\\d{1,2}\\s*节|第\\s*[1-9一二三四五六七八九十]\\s*大?节|\\b0?[89]:\\d{2}\\b|\\b1[0-9]:\\d{2}\\b/g;
          function isVisible(el, doc) {
            if (!el || !el.getClientRects || !el.getClientRects().length) return false;
            try {
              var st = doc.defaultView.getComputedStyle(el);
              return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity || '1') > 0;
            } catch (e) { return true; }
          }
          function walk(doc, depth) {
            if (!doc || depth > 4 || login) return;
            var pwd = doc.querySelectorAll('input[type=password], input[autocomplete=one-time-code]');
            for (var i = 0; i < pwd.length; i++) {
              if (isVisible(pwd[i], doc)) { login = true; return; }
            }
            var smsInputs = doc.querySelectorAll("input[placeholder*='验证码'], input[placeholder*='短信'], input[placeholder*='手机号'], input[name*='captcha'], input[name*='verify']");
            var visibleSms = 0;
            for (var s = 0; s < smsInputs.length; s++) {
              if (isVisible(smsInputs[s], doc)) visibleSms++;
            }
            if (visibleSms >= 1 && /登录|登入|身份认证|获取验证码|短信登录/.test(((doc.body && doc.body.innerText) || '').slice(0, 1200))) {
              login = true;
              return;
            }
            var tables = doc.querySelectorAll('table');
            for (var t = 0; t < tables.length; t++) {
              var tbl = tables[t];
              if (!isVisible(tbl, doc)) continue;
              var txt = (tbl.innerText || '').trim();
              if (txt.length < 160) continue;
              var foundDays = {};
              for (var d = 0; d < dayTokens.length; d++) {
                if (txt.indexOf(dayTokens[d]) !== -1) foundDays[d % 8] = true;
              }
              var dayCount = Object.keys(foundDays).length;
              var pHits = (txt.match(periodRe) || []).length;
              var wHits = (txt.match(weekRangeRe) || []).length;
              if (dayCount >= 4 && (pHits >= 3 || wHits >= 2)) {
                tableReady = true;
              }
            }
            if (doc.body) {
              var bodyText = (doc.body.innerText || '').slice(0, 30000);
              if (appOnlyRe.test(bodyText)) appOnly = true;
              var cm = bodyText.match(cardScheduleRe);
              if (cm) cardHits += cm.length;
              var wm = bodyText.match(weekRangeRe);
              if (wm) weekHits += wm.length;
            }
            var nested = doc.querySelectorAll('iframe,frame');
            for (var n = 0; n < nested.length; n++) {
              if (!isVisible(nested[n], doc)) continue;
              try { walk(nested[n].contentDocument, depth + 1); } catch (e) {}
            }
          }
          walk(document, 0);
          if (login) return JSON.stringify({ status: 'login' });
          var cardReady = cardHits >= 3 && (weekHits >= 2 || titleHint || cardHits >= 5);
          if (tableReady || cardReady) {
            return JSON.stringify({ status: 'ready', reason: tableReady ? 'table' : 'cards' });
          }
          if (appOnly) return JSON.stringify({ status: 'app_only' });
          return JSON.stringify({ status: 'browsing' });
        })()
        """;

    private WebView webView;
    private boolean dark;
    private EditText urlInput;
    private ProgressBar progressBar;
    private Button desktopToggleBtn;
    private Button autoToggleBtn;
    private Button extractBtn;
    private TextView hintTv;
    private String mobileUa;
    private boolean desktopMode = false;
    private boolean autoExtractEnabled = false;
    private boolean timetableDetected = false;
    private boolean autoExtractPending = false;
    private boolean sawAppOnly = false;
    private boolean extracting = false;
    private int pageGeneration;
    private boolean mainPageFailed;
    private String mainPageUrl = "";
    private boolean clearHistoryOnLoad;
    private long lastSchemeToastAt = 0L;
    private String startUrl = "";
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private Runnable probeRunnable;
    private Runnable autoExtractRunnable;

    private int color(String light, String night) {
        return Color.parseColor(dark ? night : light);
    }

    private int dp(int v) {
        return Math.round(
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()
            )
        );
    }

    private GradientDrawable pillBg(int fillColor, int strokeColor, int radiusDp) {
        GradientDrawable gd = new GradientDrawable();
        gd.setColor(fillColor);
        gd.setCornerRadius(dp(radiusDp));
        if (strokeColor != Color.TRANSPARENT) {
            gd.setStroke(dp(1), strokeColor);
        }
        return gd;
    }

    static String normalizeUrl(String raw) {
        if (raw == null) return null;
        String value = raw.trim();
        if (value.isEmpty() || value.length() > 8192 || value.contains("\\")
            || value.matches("(?s).*\\s.*")) return null;
        if (value.regionMatches(true, 0, "https://", 0, 8)) {
            value = "https://" + value.substring(8);
        } else if (value.regionMatches(true, 0, "http://", 0, 7)) {
            value = "http://" + value.substring(7);
        } else {
            if (value.matches("(?i)^[a-z][a-z0-9+.-]*:(?![0-9]+(?:[/?#]|$)).*")) return null;
            value = "https://" + value;
        }
        try {
            URL url = new URL(value);
            if (url.getHost().isEmpty() || url.getUserInfo() != null || url.getPort() > 65535) return null;
            return value;
        } catch (MalformedURLException e) {
            return null;
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        startUrl = normalizeUrl(getIntent().getStringExtra(EXTRA_URL));
        autoExtractEnabled = getIntent().getBooleanExtra(EXTRA_AUTO_EXTRACT, false);
        if (startUrl == null) {
            finishWithError("请输入有效的教务系统网址");
            return;
        }

        dark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
            == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
        int surface = color("#FFFFFF", "#1E1F20");
        getWindow().setStatusBarColor(Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? surface : Color.BLACK);
        getWindow().setNavigationBarColor(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? surface : Color.BLACK);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(color("#F8FAFD", "#131314"));

        // Top toolbar
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(surface);
        topBar.setPadding(dp(6), dp(6), dp(8), dp(6));

        TextView closeBtn = makeIconTextButton("✕", 16);
        closeBtn.setContentDescription("关闭");
        closeBtn.setOnClickListener(v -> finishCancelled());

        TextView backBtn = makeIconTextButton("‹", 22);
        backBtn.setContentDescription("后退");
        backBtn.setOnClickListener(v -> {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
            } else {
                finishCancelled();
            }
        });

        TextView reloadBtn = makeIconTextButton("↻", 17);
        reloadBtn.setContentDescription("刷新");
        reloadBtn.setOnClickListener(v -> {
            if (webView != null) webView.reload();
        });

        urlInput = new EditText(this);
        urlInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setSingleLine(true);
        urlInput.setSelectAllOnFocus(true);
        urlInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        urlInput.setTextColor(color("#1F1F1F", "#E3E3E3"));
        urlInput.setHintTextColor(color("#80868B", "#BDC1C6"));
        urlInput.setHint("输入教务网址...");
        urlInput.setBackground(pillBg(color("#F1F4F9", "#303134"), Color.TRANSPARENT, 18));
        urlInput.setPadding(dp(11), dp(6), dp(11), dp(6));
        urlInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlInput.setText(startUrl);
        urlInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_GO
                || (event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER)) {
                String next = normalizeUrl(urlInput.getText().toString());
                if (next != null && webView != null) {
                    navigateTo(next);
                    hideKeyboard(urlInput);
                } else {
                    Toast.makeText(this, "网址格式不正确", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
            return false;
        });
        urlInput.setMinHeight(dp(36));
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        urlLp.setMargins(dp(4), 0, dp(6), 0);

        desktopToggleBtn = new Button(this);
        desktopToggleBtn.setAllCaps(false);
        desktopToggleBtn.setText("电脑版");
        desktopToggleBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        desktopToggleBtn.setTextColor(color("#3C4043", "#E3E3E3"));
        desktopToggleBtn.setBackground(pillBg(color("#F1F4F9", "#303134"), color("#DADCE0", "#5F6368"), 16));
        desktopToggleBtn.setPadding(dp(10), 0, dp(10), 0);
        desktopToggleBtn.setMinWidth(0);
        desktopToggleBtn.setMinimumWidth(0);
        desktopToggleBtn.setMinHeight(dp(32));
        desktopToggleBtn.setMinimumHeight(dp(32));
        desktopToggleBtn.setOnClickListener(v -> toggleDesktopMode());
        LinearLayout.LayoutParams uaLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );

        topBar.addView(closeBtn);
        topBar.addView(backBtn);
        topBar.addView(reloadBtn);
        topBar.addView(urlInput, urlLp);
        topBar.addView(desktopToggleBtn, uaLp);

        // Progress bar
        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setVisibility(View.GONE);
        LinearLayout.LayoutParams progLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(2)
        );

        // WebView
        webView = new WebView(this);
        // Isolate portal cookies/storage from Capacitor where the installed WebView supports it.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            WebViewCompat.setProfile(webView, "campus-portal");
        }
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setSupportZoom(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        // Treat target="_blank" as top-level navigation; do not reissue POST forms as GET.
        ws.setSupportMultipleWindows(false);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        mobileUa = ws.getUserAgentString();
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                pageGeneration++;
                mainPageUrl = url == null ? "" : url;
                mainPageFailed = false;
                cancelProbe();
                cancelAutoExtractCountdown();
                extracting = false;
                timetableDetected = false;
                extractBtn.setEnabled(false);
                autoToggleBtn.setEnabled(true);
                hintTv.setText("正在加载…");
                updateAutoUiState();
            }

            // The WebResourceRequest overload alone misses API 22 and 23.
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (isWebLink(url)) {
                    mainPageUrl = url;
                    return false;
                }
                notifyBlockedScheme(url);
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (isWebLink(url)) {
                    if (request.isForMainFrame()) mainPageUrl = url;
                    return false;
                }
                notifyBlockedScheme(url);
                return true;
            }

            private boolean isWebLink(String url) {
                return url != null && (url.startsWith("https://") || url.startsWith("http://"))
                    && normalizeUrl(url) != null;
            }

            private void notifyBlockedScheme(String url) {
                if (url == null || url.startsWith("javascript:") || url.startsWith("about:")
                    || url.startsWith("blob:") || url.startsWith("data:")) {
                    return;
                }
                sawAppOnly = true;
                updateAutoUiState();
                long now = System.currentTimeMillis();
                if (now - lastSchemeToastAt > 2500L) {
                    lastSchemeToastAt = now;
                    Toast.makeText(
                        PortalBrowserActivity.this,
                        "页面尝试唤起外部 App，若无法网页登录请返回改用原图导课",
                        Toast.LENGTH_LONG
                    ).show();
                }
                if (hintTv != null) {
                    hintTv.setText("该链接尝试跳转原 App，若无法登录可返回用原图导课");
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showPageError(error != null && error.getErrorCode() == ERROR_FAILED_SSL_HANDSHAKE);
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int code, String description, String url) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) showPageError(code == ERROR_FAILED_SSL_HANDSHAKE);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request == null || !request.isForMainFrame() || response == null) return;
                int status = response.getStatusCode();
                if (status == 403 || status == 404 || status >= 500) showPageError(false);
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                // Keep strict TLS verification — never bypass invalid/expired certificates.
                handler.cancel();
                // This callback can also describe a blocked image or script on a valid page.
                String url = error == null ? null : error.getUrl();
                String currentUrl = view.getUrl();
                boolean isCurrentMain = url != null && (url.equals(mainPageUrl) || url.equals(currentUrl));
                // Before any page has finished loading, an SSL error blocks the top-level navigation.
                boolean isInitialNavigation = currentUrl == null || currentUrl.isEmpty();
                if (isCurrentMain || isInitialNavigation) {
                    showPageError(true);
                }
            }

            private void showPageError(boolean certificate) {
                if (mainPageFailed && !certificate) return;
                mainPageFailed = true;
                cancelProbe();
                cancelAutoExtractCountdown();
                extracting = false;
                timetableDetected = false;
                updateAutoUiState();
                autoToggleBtn.setEnabled(false);
                extractBtn.setEnabled(false);
                hintTv.setText(certificate
                    ? "证书异常，请切换入口或用截图导入"
                    : "页面无法访问，可返回改选 WebVPN 或统一身份认证");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                // WebView can finish loading its own error page after reporting a failure.
                if (mainPageFailed) return;
                extractBtn.setEnabled(!extracting);
                if (clearHistoryOnLoad) {
                    view.clearHistory();
                    clearHistoryOnLoad = false;
                }
                if (url != null && !urlInput.hasFocus()) {
                    urlInput.setText(url);
                    urlInput.setSelection(0);
                }
                cancelAutoExtractCountdown();
                timetableDetected = false;
                sawAppOnly = false;
                updateAutoUiState();
                scheduleProbe(900L);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    progressBar.setVisibility(View.GONE);
                } else {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(newProgress);
                }
            }
        });

        LinearLayout.LayoutParams webLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        );

        // Divider above bottom bar
        View divider = new View(this);
        divider.setBackgroundColor(color("#E0E3EB", "#444746"));
        LinearLayout.LayoutParams divLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(1)
        );

        // Bottom extraction bar
        LinearLayout bottomBar = new LinearLayout(this);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);
        bottomBar.setBackgroundColor(surface);
        bottomBar.setPadding(dp(12), dp(8), dp(12), dp(10));

        hintTv = new TextView(this);
        hintTv.setText(autoExtractEnabled ? "登录后打开课表页，将自动识别" : "请先登录并打开个人课表");
        hintTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        hintTv.setTextColor(color("#5F6368", "#C4C7C5"));
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f
        );
        hintLp.setMargins(0, 0, dp(8), 0);

        Button clearBtn = new Button(this);
        clearBtn.setAllCaps(false);
        clearBtn.setText(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) ? "清Cookie" : "退出指引");
        clearBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        clearBtn.setTextColor(color("#3C4043", "#E3E3E3"));
        clearBtn.setBackground(pillBg(color("#F1F4F9", "#303134"), color("#DADCE0", "#5F6368"), 18));
        clearBtn.setPadding(dp(9), 0, dp(9), 0);
        clearBtn.setMinWidth(0);
        clearBtn.setMinimumWidth(0);
        clearBtn.setMinHeight(dp(36));
        clearBtn.setMinimumHeight(dp(36));
        clearBtn.setOnClickListener(v -> clearPortalCookies());
        LinearLayout.LayoutParams clearLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );
        clearLp.setMargins(0, 0, dp(6), 0);

        autoToggleBtn = new Button(this);
        autoToggleBtn.setAllCaps(false);
        autoToggleBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        autoToggleBtn.setPadding(dp(9), 0, dp(9), 0);
        autoToggleBtn.setMinWidth(0);
        autoToggleBtn.setMinimumWidth(0);
        autoToggleBtn.setMinHeight(dp(36));
        autoToggleBtn.setMinimumHeight(dp(36));
        autoToggleBtn.setOnClickListener(v -> toggleAutoExtract());
        LinearLayout.LayoutParams autoLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );
        autoLp.setMargins(0, 0, dp(6), 0);

        extractBtn = new Button(this);
        extractBtn.setAllCaps(false);
        extractBtn.setText(getResources().getConfiguration().fontScale > 1.5f ? "提取课表" : "提取当前页课表");
        extractBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        extractBtn.setTextColor(color("#FFFFFF", "#062E6F"));
        extractBtn.setBackground(pillBg(color("#1A73E8", "#A8C7FA"), Color.TRANSPARENT, 20));
        extractBtn.setPadding(dp(14), 0, dp(14), 0);
        extractBtn.setMinWidth(0);
        extractBtn.setMinimumWidth(0);
        extractBtn.setMinHeight(dp(38));
        extractBtn.setMinimumHeight(dp(38));
        extractBtn.setOnClickListener(v -> extractCurrentPage(false));
        LinearLayout.LayoutParams extractLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );

        // Let buttons grow with system font scale and keep the hint out of their width budget.
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.CENTER_VERTICAL | Gravity.END);
        actions.addView(clearBtn, clearLp);
        actions.addView(autoToggleBtn, autoLp);
        actions.addView(extractBtn, extractLp);
        updateAutoUiState();
        Configuration config = getResources().getConfiguration();
        if (config.screenWidthDp / config.fontScale < 420) {
            bottomBar.setOrientation(LinearLayout.VERTICAL);
            hintTv.setPadding(0, 0, 0, dp(6));
            hintLp.width = LinearLayout.LayoutParams.MATCH_PARENT;
            hintLp.weight = 0;
        }
        bottomBar.addView(hintTv, hintLp);
        bottomBar.addView(actions);

        root.addView(topBar, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ));
        root.addView(progressBar, progLp);
        root.addView(webView, webLp);
        root.addView(divider, divLp);
        root.addView(bottomBar, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });

        setContentView(root);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    finishCancelled();
                }
            }
        });

        webView.requestFocus();
        navigateTo(startUrl);
    }

    private void navigateTo(String url) {
        if (webView == null || url == null) return;
        mainPageUrl = url;
        mainPageFailed = false;
        if (extractBtn != null) extractBtn.setEnabled(false);
        if (autoToggleBtn != null) autoToggleBtn.setEnabled(true);
        if (hintTv != null) hintTv.setText("正在加载…");
        webView.loadUrl(url);
    }

    private TextView makeIconTextButton(String label, float sp) {
        TextView tv = new TextView(this);
        tv.setText(label);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_DIP, sp);
        tv.setTextColor(color("#3C4043", "#E3E3E3"));
        tv.setGravity(Gravity.CENTER);
        tv.setLayoutParams(new LinearLayout.LayoutParams(dp(34), dp(34)));
        return tv;
    }

    private void hideKeyboard(View v) {
        InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            imm.hideSoftInputFromWindow(v.getWindowToken(), 0);
        }
        v.clearFocus();
    }

    private void toggleDesktopMode() {
        if (webView == null) return;
        desktopMode = !desktopMode;
        webView.getSettings().setUserAgentString(desktopMode ? DESKTOP_UA : mobileUa);
        if (desktopMode) {
            desktopToggleBtn.setText("手机版");
            desktopToggleBtn.setTextColor(color("#0B57D0", "#D3E3FD"));
            desktopToggleBtn.setBackground(pillBg(color("#E8F0FE", "#004A77"), color("#A8C7FA", "#7FCFFF"), 16));
            Toast.makeText(this, "已切换为电脑版网页视图", Toast.LENGTH_SHORT).show();
        } else {
            desktopToggleBtn.setText("电脑版");
            desktopToggleBtn.setTextColor(color("#3C4043", "#E3E3E3"));
            desktopToggleBtn.setBackground(pillBg(color("#F1F4F9", "#303134"), color("#DADCE0", "#5F6368"), 16));
            Toast.makeText(this, "已切回手机版网页视图", Toast.LENGTH_SHORT).show();
        }
        webView.reload();
    }

    private void clearPortalCookies() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            // Older WebViews share the app's CookieManager. Never clear it for one site.
            new AlertDialog.Builder(this)
                .setTitle("退出教务登录")
                .setMessage("此设备的系统浏览器不支持独立会话，请在教务页面内选择退出登录。")
                .setPositiveButton("知道了", null)
                .show();
            return;
        }
        cancelProbe();
        cancelAutoExtractCountdown();
        timetableDetected = false;
        updateAutoUiState();
        webView.stopLoading();
        WebViewCompat.getProfile(webView).getWebStorage().deleteAllData();
        WebViewCompat.getProfile(webView).getCookieManager().removeAllCookies(removed -> {
            if (webView == null || isFinishing()) return;
            clearHistoryOnLoad = true;
            navigateTo(startUrl);
            Toast.makeText(this, "已清除登录 Cookie", Toast.LENGTH_SHORT).show();
        });
    }

    private String captureWebViewScreenshotDataUrl() {
        if (webView == null || webView.getWidth() <= 0 || webView.getHeight() <= 0) {
            return "";
        }
        try {
            int w = webView.getWidth();
            int h = webView.getHeight();
            // Keep native WebView resolution (only guard against extreme OOM dimensions)
            // and use ARGB_8888 + lossless PNG so dense timetable text stays razor-sharp.
            float scale = Math.min(1f, Math.min(2160f / w, 4800f / h));
            Bitmap target = Bitmap.createBitmap(Math.max(1, Math.round(w * scale)),
                Math.max(1, Math.round(h * scale)), Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(target);
            canvas.scale(scale, scale);
            canvas.drawColor(Color.WHITE);
            webView.draw(canvas);

            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            target.compress(Bitmap.CompressFormat.PNG, 100, baos);
            target.recycle();
            String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
            return "data:image/png;base64," + b64;
        } catch (RuntimeException | OutOfMemoryError ignored) {
            return "";
        }
    }

    private void updateAutoUiState() {
        if (autoToggleBtn != null) {
            if (autoExtractPending) {
                autoToggleBtn.setText("暂停自动");
                autoToggleBtn.setTextColor(color("#B06000", "#FDD663"));
                autoToggleBtn.setBackground(pillBg(color("#FEF7E0", "#3F2F0A"), color("#F9AB00", "#FDD663"), 18));
            } else if (autoExtractEnabled) {
                autoToggleBtn.setText("自动:开");
                autoToggleBtn.setTextColor(color("#137333", "#81C995"));
                autoToggleBtn.setBackground(pillBg(color("#E6F4EA", "#133220"), color("#A8DAB5", "#34A853"), 18));
            } else {
                autoToggleBtn.setText("自动:关");
                autoToggleBtn.setTextColor(color("#3C4043", "#E3E3E3"));
                autoToggleBtn.setBackground(pillBg(color("#F1F4F9", "#303134"), color("#DADCE0", "#5F6368"), 18));
            }
        }
        if (extractBtn != null && !extracting) {
            boolean largeFont = getResources().getConfiguration().fontScale > 1.5f;
            if (timetableDetected) {
                extractBtn.setText(largeFont ? "提取课表✓" : "检测到课表 · 提取");
                extractBtn.setTextColor(color("#FFFFFF", "#052E16"));
                extractBtn.setBackground(pillBg(color("#188038", "#81C995"), Color.TRANSPARENT, 20));
            } else {
                extractBtn.setText(largeFont ? "提取课表" : "提取当前页课表");
                extractBtn.setTextColor(color("#FFFFFF", "#062E6F"));
                extractBtn.setBackground(pillBg(color("#1A73E8", "#A8C7FA"), Color.TRANSPARENT, 20));
            }
        }
    }

    private void cancelProbe() {
        if (probeRunnable != null) {
            mainHandler.removeCallbacks(probeRunnable);
            probeRunnable = null;
        }
    }

    private void cancelAutoExtractCountdown() {
        if (autoExtractRunnable != null) {
            mainHandler.removeCallbacks(autoExtractRunnable);
            autoExtractRunnable = null;
        }
        autoExtractPending = false;
    }

    private void toggleAutoExtract() {
        if (extracting) return;
        if (autoExtractPending) {
            cancelAutoExtractCountdown();
            autoExtractEnabled = false;
            updateAutoUiState();
            if (hintTv != null) {
                hintTv.setText("已暂停自动提取，确认学期后点击右侧按钮提取");
            }
            Toast.makeText(this, "已暂停自动提取", Toast.LENGTH_SHORT).show();
            return;
        }
        autoExtractEnabled = !autoExtractEnabled;
        updateAutoUiState();
        if (autoExtractEnabled) {
            if (timetableDetected) {
                startAutoExtractCountdown();
            } else {
                if (hintTv != null) hintTv.setText("已开启自动识别，打开课表页后将自动提取");
                scheduleProbe(400L);
            }
        } else if (hintTv != null) {
            hintTv.setText(timetableDetected ? "已检测到课表，点击右侧按钮立即提取" : "请先登录并打开个人课表");
        }
    }

    private void startAutoExtractCountdown() {
        cancelAutoExtractCountdown();
        if (extracting || isFinishing() || webView == null) return;
        autoExtractPending = true;
        updateAutoUiState();
        if (hintTv != null) {
            hintTv.setText("已检测到课表，1.5秒后自动提取（点「暂停自动」可手动操作）");
        }
        autoExtractRunnable = () -> {
            autoExtractRunnable = null;
            if (!autoExtractPending || extracting || isFinishing() || webView == null) return;
            autoExtractPending = false;
            if (webView.getProgress() < 100) {
                scheduleProbe(1200L);
                return;
            }
            extractCurrentPage(true);
        };
        mainHandler.postDelayed(autoExtractRunnable, 1500L);
    }

    private void scheduleProbe(long delayMs) {
        cancelProbe();
        if (webView == null || mainPageFailed || isFinishing() || extracting || autoExtractPending) return;
        probeRunnable = () -> {
            probeRunnable = null;
            runTimetableProbe();
        };
        mainHandler.postDelayed(probeRunnable, delayMs);
    }

    private void runTimetableProbe() {
        if (webView == null || mainPageFailed || isFinishing() || extracting || autoExtractPending) return;
        if (webView.getProgress() < 100) {
            scheduleProbe(1200L);
            return;
        }
        final String probedUrl = webView.getUrl();
        final int generation = pageGeneration;
        webView.evaluateJavascript(DETECT_TIMETABLE_JS, rawValue -> {
            if (generation != pageGeneration || mainPageFailed) return;
            if (webView == null || isFinishing() || extracting || autoExtractPending) return;
            if (probedUrl != null && !probedUrl.equals(webView.getUrl())) {
                scheduleProbe(1000L);
                return;
            }
            try {
                Object parsed = new JSONTokener(rawValue).nextValue();
                if (!(parsed instanceof String)) {
                    scheduleProbe(2000L);
                    return;
                }
                JSONObject info = new JSONObject((String) parsed);
                String status = info.optString("status", "browsing");
                if ("ready".equals(status) || "login".equals(status)) sawAppOnly = false;
                if ("ready".equals(status)) {
                    timetableDetected = true;
                    updateAutoUiState();
                    if (autoExtractEnabled) {
                        startAutoExtractCountdown();
                    } else if (hintTv != null) {
                        hintTv.setText("已检测到课表，点击右侧按钮即可提取");
                    }
                    return;
                }
                timetableDetected = false;
                updateAutoUiState();
                if ("login".equals(status)) {
                    if (hintTv != null) {
                        hintTv.setText(autoExtractEnabled
                            ? "请先完成登录，进入课表页后将自动提取"
                            : "请先登录并打开个人课表");
                    }
                    scheduleProbe(2200L);
                } else if ("app_only".equals(status)) {
                    sawAppOnly = true;
                    updateAutoUiState();
                    if (hintTv != null) {
                        hintTv.setText("该页面限制在原 App 打开，可切电脑版或截屏后分享导入");
                    }
                    scheduleProbe(2600L);
                } else {
                    if (hintTv != null) {
                        hintTv.setText(autoExtractEnabled
                            ? "登录后打开课表页，将自动识别"
                            : "请先登录并打开个人课表");
                    }
                    scheduleProbe(2000L);
                }
            } catch (Exception ignored) {
                scheduleProbe(2400L);
            }
        });
    }

    private void extractCurrentPage(boolean triggeredByAuto) {
        if (extracting || mainPageFailed || webView == null) return;
        cancelProbe();
        cancelAutoExtractCountdown();
        extracting = true;
        extractBtn.setEnabled(false);
        extractBtn.setText(triggeredByAuto ? "自动提取中..." : "提取中...");

        String pageUrl = webView.getUrl();
        final int generation = pageGeneration;
        webView.evaluateJavascript(EXTRACT_JS, rawValue -> {
            if (generation != pageGeneration || mainPageFailed) return;
            if (webView == null || isFinishing()) return;
            if (pageUrl == null || !pageUrl.equals(webView.getUrl()) || webView.getProgress() < 100) {
                retryExtraction("页面正在切换，请加载完成后重试", triggeredByAuto);
                return;
            }
            try {
                Object parsed = new JSONTokener(rawValue).nextValue();
                if (!(parsed instanceof String)) {
                    retryExtraction("请等课表页加载完成后重试", triggeredByAuto);
                    return;
                }
                JSONObject inner = new JSONObject((String) parsed);
                if (inner.optBoolean("login")) {
                    retryExtraction("请先完成登录，进入个人课表页后再提取", triggeredByAuto);
                    return;
                }
                if (inner.optBoolean("tooLarge")) {
                    retryExtraction("页面内容过多，请单独打开课表页或使用截图导入", triggeredByAuto);
                    return;
                }
                String screenshotDataUrl = captureWebViewScreenshotDataUrl();
                String tablesHtml = inner.optString("tablesHtml", "");
                String combinedHtml = tablesHtml.isEmpty()
                    ? ""
                    : "<!doctype html><html><head><meta charset=\"utf-8\"></head><body>"
                        + tablesHtml
                        + "</body></html>";

                if (screenshotDataUrl.isEmpty() && combinedHtml.isEmpty() && inner.optString("text").isEmpty()) {
                    retryExtraction("未获取到课表内容，请刷新后重试", triggeredByAuto);
                    return;
                }
                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("autoExtracted", triggeredByAuto);
                out.put("title", inner.optString("title", ""));
                out.put("html", combinedHtml);
                out.put("text", inner.optString("text", ""));
                if (!screenshotDataUrl.isEmpty()) {
                    out.put("imageDataUrl", screenshotDataUrl);
                }
                out.put("frameCount", inner.optInt("frameCount", 1));
                out.put("tableCount", inner.optInt("tableCount", 0));

                pendingResultJson = out.toString();
                setResult(RESULT_OK, new Intent());
                finish();
            } catch (Exception e) {
                retryExtraction("提取失败，请刷新页面后重试", triggeredByAuto);
            }
        });
    }

    private void retryExtraction(String message, boolean triggeredByAuto) {
        extracting = false;
        extractBtn.setEnabled(true);
        updateAutoUiState();
        if (!triggeredByAuto) {
            Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
        } else if (hintTv != null) {
            hintTv.setText(message);
        }
        scheduleProbe(2200L);
    }

    private void finishCancelled() {
        cancelProbe();
        cancelAutoExtractCountdown();
        try {
            JSONObject out = new JSONObject();
            out.put("ok", false);
            out.put("cancelled", true);
            if (sawAppOnly) {
                out.put("appOnlyBlocked", true);
            }
            pendingResultJson = out.toString();
        } catch (Exception ignored) {
            pendingResultJson = "{\"ok\":false,\"cancelled\":true}";
        }
        setResult(RESULT_CANCELED);
        finish();
    }

    private void finishWithError(String msg) {
        cancelProbe();
        cancelAutoExtractCountdown();
        try {
            JSONObject out = new JSONObject();
            out.put("ok", false);
            out.put("error", msg);
            pendingResultJson = out.toString();
        } catch (Exception ignored) {
            pendingResultJson = "{\"ok\":false,\"error\":\"打开页面失败\"}";
        }
        setResult(RESULT_CANCELED);
        finish();
    }

    @Override
    protected void onPause() {
        super.onPause();
        cancelProbe();
        cancelAutoExtractCountdown();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null && !extracting) {
            scheduleProbe(1200L);
        }
    }

    @Override
    protected void onDestroy() {
        cancelProbe();
        cancelAutoExtractCountdown();
        if (webView != null) {
            webView.stopLoading();
            if (webView.getParent() instanceof ViewGroup) {
                ((ViewGroup) webView.getParent()).removeView(webView);
            }
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}

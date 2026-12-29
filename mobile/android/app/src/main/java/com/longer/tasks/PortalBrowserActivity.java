package com.longer.tasks;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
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
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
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

    private WebView webView;
    private boolean dark;
    private EditText urlInput;
    private ProgressBar progressBar;
    private Button desktopToggleBtn;
    private Button extractBtn;
    private String mobileUa;
    private boolean desktopMode = false;
    private boolean extracting = false;
    private boolean clearHistoryOnLoad;
    private String startUrl = "";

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
                    webView.loadUrl(next);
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
            // The WebResourceRequest overload alone misses API 22 and 23.
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isWebLink(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isWebLink(request.getUrl().toString());
            }

            private boolean isWebLink(String url) {
                return url != null && (url.startsWith("https://") || url.startsWith("http://"))
                    && normalizeUrl(url) != null;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (clearHistoryOnLoad) {
                    view.clearHistory();
                    clearHistoryOnLoad = false;
                }
                if (url != null && !urlInput.hasFocus()) {
                    urlInput.setText(url);
                    urlInput.setSelection(0);
                }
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

        TextView hintTv = new TextView(this);
        hintTv.setText("请先登录并打开个人课表");
        hintTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        hintTv.setTextColor(color("#5F6368", "#C4C7C5"));
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f
        );
        hintLp.setMargins(0, 0, dp(8), 0);

        Button clearBtn = new Button(this);
        clearBtn.setAllCaps(false);
        clearBtn.setText(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) ? "清除登录" : "退出指引");
        clearBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        clearBtn.setTextColor(color("#3C4043", "#E3E3E3"));
        clearBtn.setBackground(pillBg(color("#F1F4F9", "#303134"), color("#DADCE0", "#5F6368"), 18));
        clearBtn.setPadding(dp(10), 0, dp(10), 0);
        clearBtn.setMinWidth(0);
        clearBtn.setMinimumWidth(0);
        clearBtn.setMinHeight(dp(36));
        clearBtn.setMinimumHeight(dp(36));
        clearBtn.setOnClickListener(v -> clearPortalCookies());
        LinearLayout.LayoutParams clearLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );
        clearLp.setMargins(0, 0, dp(8), 0);

        extractBtn = new Button(this);
        extractBtn.setAllCaps(false);
        extractBtn.setText(getResources().getConfiguration().fontScale > 1.5f ? "提取课表" : "提取当前页课表");
        extractBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        extractBtn.setTextColor(color("#FFFFFF", "#062E6F"));
        extractBtn.setBackground(pillBg(color("#1A73E8", "#A8C7FA"), Color.TRANSPARENT, 20));
        extractBtn.setPadding(dp(16), 0, dp(16), 0);
        extractBtn.setMinWidth(0);
        extractBtn.setMinimumWidth(0);
        extractBtn.setMinHeight(dp(38));
        extractBtn.setMinimumHeight(dp(38));
        extractBtn.setOnClickListener(v -> extractCurrentPage());
        LinearLayout.LayoutParams extractLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
        );

        // Let buttons grow with system font scale and keep the hint out of their width budget.
        LinearLayout actions = new LinearLayout(this);
        actions.setGravity(Gravity.CENTER_VERTICAL | Gravity.END);
        actions.addView(clearBtn, clearLp);
        actions.addView(extractBtn, extractLp);
        Configuration config = getResources().getConfiguration();
        if (config.screenWidthDp / config.fontScale < 340) {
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
        webView.loadUrl(startUrl);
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
        webView.stopLoading();
        WebViewCompat.getProfile(webView).getWebStorage().deleteAllData();
        WebViewCompat.getProfile(webView).getCookieManager().removeAllCookies(removed -> {
            if (webView == null || isFinishing()) return;
            clearHistoryOnLoad = true;
            webView.loadUrl(startUrl);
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

    private void extractCurrentPage() {
        if (extracting || webView == null) return;
        extracting = true;
        extractBtn.setEnabled(false);
        extractBtn.setText("提取中...");

        String pageUrl = webView.getUrl();
        webView.evaluateJavascript(EXTRACT_JS, rawValue -> {
            if (webView == null || isFinishing()) return;
            if (pageUrl == null || !pageUrl.equals(webView.getUrl()) || webView.getProgress() < 100) {
                retryExtraction("页面正在切换，请加载完成后重试");
                return;
            }
            try {
                Object parsed = new JSONTokener(rawValue).nextValue();
                if (!(parsed instanceof String)) {
                    retryExtraction("请等课表页加载完成后重试");
                    return;
                }
                JSONObject inner = new JSONObject((String) parsed);
                if (inner.optBoolean("login")) {
                    retryExtraction("请先完成登录，进入个人课表页后再提取");
                    return;
                }
                if (inner.optBoolean("tooLarge")) {
                    retryExtraction("页面内容过多，请单独打开课表页或使用截图导入");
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
                    retryExtraction("未获取到课表内容，请刷新后重试");
                    return;
                }
                JSONObject out = new JSONObject();
                out.put("ok", true);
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
                retryExtraction("提取失败，请刷新页面后重试");
            }
        });
    }

    private void retryExtraction(String message) {
        extracting = false;
        extractBtn.setEnabled(true);
        extractBtn.setText(getResources().getConfiguration().fontScale > 1.5f ? "提取课表" : "提取当前页课表");
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    private void finishCancelled() {
        try {
            JSONObject out = new JSONObject();
            out.put("ok", false);
            out.put("cancelled", true);
            pendingResultJson = out.toString();
        } catch (Exception ignored) {
            pendingResultJson = "{\"ok\":false,\"cancelled\":true}";
        }
        setResult(RESULT_CANCELED);
        finish();
    }

    private void finishWithError(String msg) {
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
    protected void onDestroy() {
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

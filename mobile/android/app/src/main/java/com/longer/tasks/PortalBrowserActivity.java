package com.longer.tasks;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.text.TextUtils;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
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
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.ByteArrayOutputStream;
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

    private static final String EXTRACT_JS =
        "(function(){"
            + "var tableParts=[];var textParts=[];var frameCount=0;var tableCount=0;"
            + "function walk(doc,depth){"
            + "  if(!doc||depth>4)return;"
            + "  frameCount++;"
            + "  try{"
            + "    var tables=doc.querySelectorAll('table');"
            + "    for(var i=0;i<tables.length;i++){"
            + "      var t=tables[i];"
            + "      var txt=(t.innerText||t.textContent||'').trim();"
            + "      if(txt.length>=20){tableParts.push(t.outerHTML);tableCount++;}"
            + "    }"
            + "    if(doc.body){"
            + "      var bodyTxt=(doc.body.innerText||'').trim();"
            + "      if(bodyTxt){textParts.push(bodyTxt.slice(0,30000));}"
            + "    }"
            + "    var frames=doc.querySelectorAll('iframe,frame');"
            + "    for(var j=0;j<frames.length;j++){"
            + "      try{var cd=frames[j].contentDocument||frames[j].contentWindow.document;walk(cd,depth+1);}catch(e){}"
            + "    }"
            + "  }catch(e){}"
            + "}"
            + "walk(document,0);"
            + "return JSON.stringify({"
            + "  url:location.href||'',"
            + "  title:document.title||'',"
            + "  frameCount:frameCount,"
            + "  tableCount:tableCount,"
            + "  tablesHtml:tableParts.join('\\n'),"
            + "  text:textParts.join('\\n\\n').slice(0,55000)"
            + "});"
            + "})()";

    private WebView webView;
    private EditText urlInput;
    private ProgressBar progressBar;
    private Button desktopToggleBtn;
    private Button extractBtn;
    private String mobileUa;
    private boolean desktopMode = false;
    private boolean extracting = false;
    private String startUrl = "";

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

    private String normalizeUrl(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        if (!s.startsWith("http://") && !s.startsWith("https://")) {
            s = "https://" + s;
        }
        Uri uri = Uri.parse(s);
        String scheme = uri.getScheme();
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
            return null;
        }
        return s;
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

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#F8FAFD"));

        // Top toolbar
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(Color.WHITE);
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
        urlInput.setSingleLine(true);
        urlInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        urlInput.setTextColor(Color.parseColor("#1F1F1F"));
        urlInput.setHintTextColor(Color.parseColor("#80868B"));
        urlInput.setHint("输入教务网址...");
        urlInput.setBackground(pillBg(Color.parseColor("#F1F4F9"), Color.TRANSPARENT, 18));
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
        LinearLayout.LayoutParams urlLp = new LinearLayout.LayoutParams(0, dp(36), 1f);
        urlLp.setMargins(dp(4), 0, dp(6), 0);

        desktopToggleBtn = new Button(this);
        desktopToggleBtn.setAllCaps(false);
        desktopToggleBtn.setText("电脑版");
        desktopToggleBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        desktopToggleBtn.setTextColor(Color.parseColor("#3C4043"));
        desktopToggleBtn.setBackground(pillBg(Color.parseColor("#F1F4F9"), Color.parseColor("#DADCE0"), 16));
        desktopToggleBtn.setPadding(dp(10), 0, dp(10), 0);
        desktopToggleBtn.setMinWidth(0);
        desktopToggleBtn.setMinimumWidth(0);
        desktopToggleBtn.setOnClickListener(v -> toggleDesktopMode());
        LinearLayout.LayoutParams uaLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, dp(32)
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
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setSupportZoom(true);
        ws.setBuiltInZoomControls(true);
        ws.setDisplayZoomControls(false);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setJavaScriptCanOpenWindowsAutomatically(true);
        ws.setSupportMultipleWindows(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        }
        mobileUa = ws.getUserAgentString();

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cm.setAcceptThirdPartyCookies(webView, true);
        }

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u != null) {
                    String scheme = u.getScheme();
                    if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                        return false;
                    }
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && !urlInput.hasFocus()) {
                    urlInput.setText(url);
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

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                // Capture target="_blank" / window.open SSO links and load them in the same WebView
                WebView tempWebView = new WebView(PortalBrowserActivity.this);
                tempWebView.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        Uri u = req.getUrl();
                        if (u != null) {
                            String scheme = u.getScheme();
                            if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                                webView.loadUrl(u.toString());
                            }
                        }
                        v.destroy();
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(tempWebView);
                resultMsg.sendToTarget();
                return true;
            }
        });

        LinearLayout.LayoutParams webLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        );

        // Divider above bottom bar
        View divider = new View(this);
        divider.setBackgroundColor(Color.parseColor("#E0E3EB"));
        LinearLayout.LayoutParams divLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(1)
        );

        // Bottom extraction bar
        LinearLayout bottomBar = new LinearLayout(this);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);
        bottomBar.setBackgroundColor(Color.WHITE);
        bottomBar.setPadding(dp(12), dp(8), dp(12), dp(10));

        TextView hintTv = new TextView(this);
        hintTv.setText("登录后打开「个人课表」再点提取");
        hintTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        hintTv.setTextColor(Color.parseColor("#5F6368"));
        hintTv.setEllipsize(TextUtils.TruncateAt.END);
        hintTv.setMaxLines(2);
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f
        );
        hintLp.setMargins(0, 0, dp(8), 0);

        Button clearBtn = new Button(this);
        clearBtn.setAllCaps(false);
        clearBtn.setText("清登录");
        clearBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        clearBtn.setTextColor(Color.parseColor("#3C4043"));
        clearBtn.setBackground(pillBg(Color.parseColor("#F1F4F9"), Color.parseColor("#DADCE0"), 18));
        clearBtn.setPadding(dp(10), 0, dp(10), 0);
        clearBtn.setMinWidth(0);
        clearBtn.setMinimumWidth(0);
        clearBtn.setOnClickListener(v -> clearPortalCookies());
        LinearLayout.LayoutParams clearLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, dp(36)
        );
        clearLp.setMargins(0, 0, dp(8), 0);

        extractBtn = new Button(this);
        extractBtn.setAllCaps(false);
        extractBtn.setText("提取当前页课表");
        extractBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f);
        extractBtn.setTextColor(Color.WHITE);
        extractBtn.setBackground(pillBg(Color.parseColor("#1A73E8"), Color.TRANSPARENT, 20));
        extractBtn.setPadding(dp(16), 0, dp(16), 0);
        extractBtn.setMinWidth(0);
        extractBtn.setMinimumWidth(0);
        extractBtn.setOnClickListener(v -> extractCurrentPage());
        LinearLayout.LayoutParams extractLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, dp(38)
        );

        bottomBar.addView(hintTv, hintLp);
        bottomBar.addView(clearBtn, clearLp);
        bottomBar.addView(extractBtn, extractLp);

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

        webView.loadUrl(startUrl);
    }

    private TextView makeIconTextButton(String label, float sp) {
        TextView tv = new TextView(this);
        tv.setText(label);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        tv.setTextColor(Color.parseColor("#3C4043"));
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
            desktopToggleBtn.setTextColor(Color.parseColor("#0B57D0"));
            desktopToggleBtn.setBackground(pillBg(Color.parseColor("#E8F0FE"), Color.parseColor("#A8C7FA"), 16));
            Toast.makeText(this, "已切换为电脑版网页视图", Toast.LENGTH_SHORT).show();
        } else {
            desktopToggleBtn.setText("电脑版");
            desktopToggleBtn.setTextColor(Color.parseColor("#3C4043"));
            desktopToggleBtn.setBackground(pillBg(Color.parseColor("#F1F4F9"), Color.parseColor("#DADCE0"), 16));
            Toast.makeText(this, "已切回手机版网页视图", Toast.LENGTH_SHORT).show();
        }
        webView.reload();
    }

    private void clearPortalCookies() {
        CookieManager cm = CookieManager.getInstance();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cm.removeAllCookies(val -> {
                cm.flush();
                if (webView != null) {
                    webView.clearCache(true);
                    webView.loadUrl(startUrl);
                }
                Toast.makeText(this, "已清除教务登录态", Toast.LENGTH_SHORT).show();
            });
        } else {
            if (webView != null) {
                webView.clearCache(true);
                webView.loadUrl(startUrl);
            }
        }
    }

    private String captureWebViewScreenshotDataUrl() {
        if (webView == null || webView.getWidth() <= 0 || webView.getHeight() <= 0) {
            return "";
        }
        try {
            int w = webView.getWidth();
            int h = webView.getHeight();
            Bitmap raw = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565);
            Canvas canvas = new Canvas(raw);
            canvas.drawColor(Color.WHITE);
            webView.draw(canvas);

            Bitmap target = raw;
            if (w > 1080) {
                int newH = Math.max(1, Math.round((float) h * 1080f / (float) w));
                target = Bitmap.createScaledBitmap(raw, 1080, newH, true);
                raw.recycle();
            }

            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            target.compress(Bitmap.CompressFormat.JPEG, 82, baos);
            target.recycle();
            String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
            return "data:image/jpeg;base64," + b64;
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void extractCurrentPage() {
        if (extracting || webView == null) return;
        extracting = true;
        extractBtn.setEnabled(false);
        extractBtn.setText("提取中...");

        final String screenshotDataUrl = captureWebViewScreenshotDataUrl();
        final String fallbackUrl = webView.getUrl() != null ? webView.getUrl() : startUrl;
        final String fallbackTitle = webView.getTitle() != null ? webView.getTitle() : "";

        webView.evaluateJavascript(EXTRACT_JS, rawValue -> {
            try {
                String jsonString = "";
                if (rawValue != null && !"null".equals(rawValue)) {
                    Object parsed = new JSONTokener(rawValue).nextValue();
                    if (parsed instanceof String) {
                        jsonString = (String) parsed;
                    }
                }
                JSONObject inner = jsonString.isEmpty() ? new JSONObject() : new JSONObject(jsonString);
                String tablesHtml = inner.optString("tablesHtml", "");
                String combinedHtml = tablesHtml.isEmpty()
                    ? ""
                    : "<!doctype html><html><head><meta charset=\"utf-8\"></head><body>"
                        + tablesHtml
                        + "</body></html>";

                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("url", inner.optString("url", fallbackUrl));
                out.put("title", inner.optString("title", fallbackTitle));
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
                extracting = false;
                extractBtn.setEnabled(true);
                extractBtn.setText("提取当前页课表");
                Toast.makeText(this, "提取失败，请刷新页面后重试", Toast.LENGTH_SHORT).show();
            }
        });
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
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}

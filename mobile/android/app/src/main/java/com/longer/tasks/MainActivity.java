package com.longer.tasks;

import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Parcelable;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    public static final String PERFECT_CAMPUS_PACKAGE = "com.newcapec.mobile.ncp";
    private static final int MAX_SHARED_IMAGES = 6;
    private static final int MAX_SHARED_IMAGE_BYTES = 16 * 1024 * 1024;
    private static volatile String pendingShareJson = null;

    private final ExecutorService shareExecutor = Executors.newSingleThreadExecutor();
    private long lastBackPressAt = 0L;
    private ActivityResultLauncher<Intent> portalBrowserLauncher;

    private static final Map<String, String> ICON_ALIASES = new LinkedHashMap<>();
    static {
        ICON_ALIASES.put("porcelain", "com.longer.tasks.LauncherPorcelain");
        ICON_ALIASES.put("sapphire", "com.longer.tasks.LauncherSapphire");
        ICON_ALIASES.put("midnight", "com.longer.tasks.LauncherMidnight");
        ICON_ALIASES.put("acrylic", "com.longer.tasks.LauncherAcrylic");
    }

    public static boolean isPerfectCampusAppInstalled(Context context) {
        if (context == null) return false;
        PackageManager pm = context.getPackageManager();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(PERFECT_CAMPUS_PACKAGE, PackageManager.PackageInfoFlags.of(0));
            } else {
                pm.getPackageInfo(PERFECT_CAMPUS_PACKAGE, 0);
            }
            return true;
        } catch (Exception ignored) {
            return pm.getLaunchIntentForPackage(PERFECT_CAMPUS_PACKAGE) != null;
        }
    }

    /**
     * Launch the installed Perfect Campus app (com.newcapec.mobile.ncp) using official Android Intents.
     * Tries the provided URL / wanxiao:// deep link first, then falls back to launching the app home screen.
     */
    public static boolean launchPerfectCampusApp(Context context, String rawUrl) {
        if (context == null) return false;
        String trimmed = rawUrl == null ? "" : rawUrl.trim();

        // 1. Try targeted ACTION_VIEW if caller gave a wanxiao:// or http(s):// link
        if (!trimmed.isEmpty()
            && (trimmed.startsWith("wanxiao://") || trimmed.startsWith("https://") || trimmed.startsWith("http://"))) {
            try {
                Intent viewIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
                viewIntent.setPackage(PERFECT_CAMPUS_PACKAGE);
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(viewIntent);
                return true;
            } catch (ActivityNotFoundException | SecurityException ignored) {
                // Fall through to wanxiao:// scheme or main launcher
            }
            if (trimmed.startsWith("wanxiao://")) {
                try {
                    Intent anyIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
                    anyIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(anyIntent);
                    return true;
                } catch (ActivityNotFoundException | SecurityException ignored) {
                    // Fall through
                }
            }
        }

        // 2. Try standard wanxiao:// scheme targeting Perfect Campus
        try {
            Intent schemeIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("wanxiao://"));
            schemeIntent.setPackage(PERFECT_CAMPUS_PACKAGE);
            schemeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(schemeIntent);
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            // Fall through to standard launcher intent
        }

        // 3. Fallback: launch Perfect Campus main launcher activity
        try {
            Intent launch = context.getPackageManager().getLaunchIntentForPackage(PERFECT_CAMPUS_PACKAGE);
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(launch);
                return true;
            }
        } catch (Exception ignored) {
            // Not installed or unavailable
        }
        return false;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SchoolWebsitePlugin.class);
        super.onCreate(savedInstanceState);

        portalBrowserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                String json = PortalBrowserActivity.consumePendingResultJson();
                if (json == null || json.isEmpty()) {
                    json = "{\"ok\":false,\"cancelled\":true}";
                }
                deliverPortalResult(json);
            }
        );

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new TasksAndroidBridge(), "TasksAndroidBridge");
        }

        handleIncomingShareIntent(getIntent());

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().evaluateJavascript(
                        "(function(){ try { return window.__handleNativeBack ? Boolean(window.__handleNativeBack()) : false; } catch(e) { return false; } })()",
                        result -> {
                            if ("true".equals(result)) {
                                return;
                            }
                            if (getBridge().getWebView().canGoBack()) {
                                getBridge().getWebView().goBack();
                                return;
                            }
                            long now = System.currentTimeMillis();
                            if (now - lastBackPressAt < 2000L) {
                                moveTaskToBack(true);
                            } else {
                                lastBackPressAt = now;
                                Toast.makeText(MainActivity.this, "再按一次返回桌面", Toast.LENGTH_SHORT).show();
                            }
                        }
                    );
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingShareIntent(intent);
    }

    @Override
    public void onDestroy() {
        shareExecutor.shutdownNow();
        super.onDestroy();
    }

    private void handleIncomingShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String type = intent.getType();
        if (type == null || (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action))) {
            return;
        }

        if ("text/plain".equals(type) && Intent.ACTION_SEND.equals(action)) {
            String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (sharedText == null || sharedText.trim().isEmpty()) return;
            try {
                JSONObject obj = new JSONObject();
                obj.put("kind", "text");
                obj.put("text", sharedText.trim().substring(0, Math.min(sharedText.trim().length(), 60000)));
                pendingShareJson = obj.toString();
                notifyWebViewShareReady();
            } catch (Exception ignored) {
                // Ignore malformed payload
            }
            return;
        }

        if (!type.startsWith("image/")) return;

        final List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri uri = getParcelableExtraCompat(intent, Intent.EXTRA_STREAM, Uri.class);
            if (uri != null) uris.add(uri);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = getParcelableArrayListExtraCompat(intent, Intent.EXTRA_STREAM, Uri.class);
            if (list != null) {
                for (Uri u : list) {
                    if (u != null) uris.add(u);
                    if (uris.size() >= MAX_SHARED_IMAGES) break;
                }
            }
        }
        if (uris.isEmpty()) return;

        final Context appCtx = getApplicationContext();
        shareExecutor.execute(() -> {
            try {
                JSONArray items = new JSONArray();
                for (int idx = 0; idx < uris.size(); idx++) {
                    Uri uri = uris.get(idx);
                    byte[] bytes = readUriBytesBounded(appCtx, uri, MAX_SHARED_IMAGE_BYTES);
                    if (bytes == null || bytes.length == 0) continue;
                    String mime = appCtx.getContentResolver().getType(uri);
                    if (mime == null || !mime.startsWith("image/")) {
                        mime = "image/png";
                    }
                    String name = queryDisplayName(appCtx, uri, "分享课表原图_" + (idx + 1) + ".png");
                    String dataUrl = "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
                    JSONObject item = new JSONObject();
                    item.put("fileName", name);
                    item.put("mimeType", mime);
                    item.put("dataUrl", dataUrl);
                    items.put(item);
                }
                if (items.length() == 0) return;
                JSONObject payload = new JSONObject();
                payload.put("kind", "images");
                payload.put("images", items);
                pendingShareJson = payload.toString();
                runOnUiThread(this::notifyWebViewShareReady);
            } catch (Exception | OutOfMemoryError ignored) {
                runOnUiThread(() ->
                    Toast.makeText(MainActivity.this, "读取分享图片失败，请尝试在应用内点击「导入原图」", Toast.LENGTH_SHORT).show()
                );
            }
        });
    }

    private void notifyWebViewShareReady() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().evaluateJavascript(
            "if (typeof window.__onNativeSharedImportReady === 'function') window.__onNativeSharedImportReady();",
            null
        );
    }

    @SuppressWarnings("deprecation")
    private static <T extends Parcelable> T getParcelableExtraCompat(Intent intent, String key, Class<T> clazz) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, clazz);
        }
        Object raw = intent.getParcelableExtra(key);
        return clazz.isInstance(raw) ? clazz.cast(raw) : null;
    }

    @SuppressWarnings("deprecation")
    private static <T extends Parcelable> ArrayList<T> getParcelableArrayListExtraCompat(
        Intent intent,
        String key,
        Class<T> clazz
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(key, clazz);
        }
        return intent.getParcelableArrayListExtra(key);
    }

    private static byte[] readUriBytesBounded(Context ctx, Uri uri, int maxBytes) {
        try (InputStream is = ctx.getContentResolver().openInputStream(uri)) {
            if (is == null) return null;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int total = 0;
            int n;
            while ((n = is.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) return null;
                baos.write(buf, 0, n);
            }
            return baos.toByteArray();
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String queryDisplayName(Context ctx, Uri uri, String fallback) {
        try (Cursor cursor = ctx.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int col = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (col >= 0) {
                    String name = cursor.getString(col);
                    if (name != null && !name.trim().isEmpty()) return name.trim();
                }
            }
        } catch (Exception ignored) {
            // Use fallback
        }
        return fallback;
    }

    private void deliverPortalResult(String json) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        String safeJsArg = json.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
        getBridge().getWebView().evaluateJavascript(
            "if (typeof window.__onNativePortalResult === 'function') window.__onNativePortalResult("
                + safeJsArg + ");",
            null
        );
    }

    private class TasksAndroidBridge {
        @JavascriptInterface
        public String getAppIcon() {
            try {
                PackageManager pm = getApplicationContext().getPackageManager();
                String pkg = getApplicationContext().getPackageName();
                for (Map.Entry<String, String> entry : ICON_ALIASES.entrySet()) {
                    ComponentName cn = new ComponentName(pkg, entry.getValue());
                    int state = pm.getComponentEnabledSetting(cn);
                    if (state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                        return entry.getKey();
                    }
                }
            } catch (Exception ignored) {
                // fallback to default
            }
            return "porcelain";
        }

        @JavascriptInterface
        public boolean setAppIcon(String iconId) {
            if (iconId == null || !ICON_ALIASES.containsKey(iconId)) {
                return false;
            }
            try {
                String current = getAppIcon();
                if (iconId.equals(current)) {
                    return true;
                }
                PackageManager pm = getApplicationContext().getPackageManager();
                String pkg = getApplicationContext().getPackageName();

                // Enable target alias FIRST so launcher always sees an active entry
                ComponentName targetCn = new ComponentName(pkg, ICON_ALIASES.get(iconId));
                pm.setComponentEnabledSetting(
                    targetCn,
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                    PackageManager.DONT_KILL_APP
                );

                for (Map.Entry<String, String> entry : ICON_ALIASES.entrySet()) {
                    if (entry.getKey().equals(iconId)) continue;
                    ComponentName otherCn = new ComponentName(pkg, entry.getValue());
                    pm.setComponentEnabledSetting(
                        otherCn,
                        PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                        PackageManager.DONT_KILL_APP
                    );
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean isCampusPortalSupported() {
            return true;
        }

        @JavascriptInterface
        public boolean isPerfectCampusInstalled() {
            return isPerfectCampusAppInstalled(getApplicationContext());
        }

        @JavascriptInterface
        public boolean openPerfectCampus(String rawUrl) {
            return launchPerfectCampusApp(MainActivity.this, rawUrl);
        }

        @JavascriptInterface
        public String consumePendingShare() {
            String out = pendingShareJson;
            pendingShareJson = null;
            return out == null ? "" : out;
        }

        @JavascriptInterface
        public boolean openCampusPortal(String url) {
            return openCampusPortalWithOptions(url, false);
        }

        @JavascriptInterface
        public boolean openCampusPortalWithOptions(String url, boolean autoExtract) {
            String target = PortalBrowserActivity.normalizeUrl(url);
            if (target == null) return false;
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(MainActivity.this, PortalBrowserActivity.class);
                    intent.putExtra(PortalBrowserActivity.EXTRA_URL, target);
                    intent.putExtra(PortalBrowserActivity.EXTRA_AUTO_EXTRACT, autoExtract);
                    portalBrowserLauncher.launch(intent);
                } catch (Exception e) {
                    // The JS caller has already received true and is waiting for a result.
                    deliverPortalResult("{\"ok\":false,\"error\":\"无法打开内置教务页面\"}");
                }
            });
            return true;
        }
    }
}

package com.longer.tasks;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.IntentCompat;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    public static final String PERFECT_CAMPUS_PACKAGE = "com.newcapec.mobile.ncp";
    private static final int MAX_SHARED_IMAGES = 6;
    private static final int MAX_SHARED_IMAGE_BYTES = 16 * 1024 * 1024;
    private static final int MAX_SHARED_BATCH_BYTES = 24 * 1024 * 1024;
    private static final AtomicReference<String> pendingShareJson = new AtomicReference<>("");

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

        if (!trimmed.isEmpty()) {
            if (!PerfectCampusLink.accepts(trimmed)) return false;
            try {
                Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
                view.setPackage(PERFECT_CAMPUS_PACKAGE);
                view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(view);
                return true;
            } catch (ActivityNotFoundException | SecurityException ignored) {
                // Never pass a private share URL to another scheme handler.
            }
        }

        // Some versions only expose a launcher, not a public course deep link.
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
            CharSequence extra = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (extra == null) return;
            String sharedText = extra.toString().trim();
            if (sharedText.isEmpty()) return;
            try {
                JSONObject obj = new JSONObject();
                obj.put("kind", "text");
                obj.put("text", sharedText.substring(0, Math.min(sharedText.length(), 60000)));
                pendingShareJson.set(obj.toString());
                notifyWebViewShareReady();
            } catch (Exception ignored) {
                // Ignore malformed payload
            }
            return;
        }

        if (!type.startsWith("image/")) return;

        // Some gallery apps send only ClipData, others duplicate EXTRA_STREAM there.
        final List<Uri> uris = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND.equals(action)) {
                addSharedImage(uris, IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class));
            } else {
                List<?> list = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
                if (list != null) {
                    for (Object item : list) {
                        if (item instanceof Uri) addSharedImage(uris, (Uri) item);
                        if (uris.size() > MAX_SHARED_IMAGES) break;
                    }
                }
            }
            ClipData clip = intent.getClipData();
            for (int i = 0; clip != null && i < clip.getItemCount() && uris.size() <= MAX_SHARED_IMAGES; i++) {
                addSharedImage(uris, clip.getItemAt(i).getUri());
            }
        } catch (RuntimeException ignored) {
            showShareError();
            return;
        }
        if (uris.size() > MAX_SHARED_IMAGES) {
            Toast.makeText(this, "每次最多分享 6 张图片，请分批导入。", Toast.LENGTH_LONG).show();
            return;
        }
        if (uris.isEmpty()) {
            showShareError();
            return;
        }

        final Context appCtx = getApplicationContext();
        shareExecutor.execute(() -> {
            try {
                JSONArray items = new JSONArray();
                int remaining = MAX_SHARED_BATCH_BYTES;
                for (int idx = 0; idx < uris.size(); idx++) {
                    Uri uri = uris.get(idx);
                    String mime = appCtx.getContentResolver().getType(uri);
                    if (mime == null || "application/octet-stream".equals(mime)) mime = type;
                    if (!mime.startsWith("image/")) continue;
                    byte[] bytes = readUriBytesBounded(appCtx, uri, Math.min(remaining, MAX_SHARED_IMAGE_BYTES));
                    if (bytes == null || bytes.length == 0) continue;
                    remaining -= bytes.length;
                    if ("image/*".equals(mime)) mime = "image/png";
                    String name = queryDisplayName(appCtx, uri, "分享课表原图_" + (idx + 1) + ".png");
                    String dataUrl = "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
                    JSONObject item = new JSONObject();
                    item.put("fileName", name);
                    item.put("mimeType", mime);
                    item.put("dataUrl", dataUrl);
                    items.put(item);
                }
                if (items.length() != uris.size()) {
                    runOnUiThread(this::showShareError);
                    return;
                }
                JSONObject payload = new JSONObject();
                payload.put("kind", "images");
                payload.put("images", items);
                pendingShareJson.set(payload.toString());
                runOnUiThread(this::notifyWebViewShareReady);
            } catch (Exception | OutOfMemoryError ignored) {
                runOnUiThread(this::showShareError);
            }
        });
    }

    private void addSharedImage(List<Uri> uris, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme()) || uris.contains(uri)) return;
        if ((getPackageName() + ".fileprovider").equals(uri.getAuthority())) return;
        uris.add(uri);
    }

    private void showShareError() {
        Toast.makeText(this, "无法读取分享图片，请分批分享或手动选择截图。", Toast.LENGTH_LONG).show();
    }

    private void notifyWebViewShareReady() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().evaluateJavascript(
            "if (typeof window.__onNativeSharedImportReady === 'function') window.__onNativeSharedImportReady();",
            null
        );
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
            return pendingShareJson.getAndSet("");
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

package com.longer.tasks;

import android.content.ComponentName;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import java.util.LinkedHashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {
    private long lastBackPressAt = 0L;

    private static final Map<String, String> ICON_ALIASES = new LinkedHashMap<>();
    static {
        ICON_ALIASES.put("porcelain", "com.longer.tasks.LauncherPorcelain");
        ICON_ALIASES.put("sapphire", "com.longer.tasks.LauncherSapphire");
        ICON_ALIASES.put("midnight", "com.longer.tasks.LauncherMidnight");
        ICON_ALIASES.put("acrylic", "com.longer.tasks.LauncherAcrylic");
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new TasksAndroidBridge(), "TasksAndroidBridge");
        }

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
    }
}

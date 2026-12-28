package com.longer.tasks;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.Dns;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

/** Anonymous public navigation only. No shared WebView cookies, form data or automatic redirects. */
@CapacitorPlugin(name = "SchoolWebsite")
public class SchoolWebsitePlugin extends Plugin {
    private static final int LIMIT = 1024 * 1024;
    private final ConcurrentMap<String, Call> pending = new ConcurrentHashMap<>();
    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .dns(SchoolWebsitePlugin::publicAddresses)
        .callTimeout(6, TimeUnit.SECONDS).build();
    private Set<String> hosts;

    private static List<InetAddress> publicAddresses(String host) throws UnknownHostException {
        List<InetAddress> addresses = new ArrayList<>();
        for (InetAddress address : Dns.SYSTEM.lookup(host)) {
            byte[] bytes = address.getAddress();
            if (address.isAnyLocalAddress() || address.isLoopbackAddress() || address.isSiteLocalAddress()
                    || address.isLinkLocalAddress() || address.isMulticastAddress()) continue;
            if (bytes.length == 16 && (bytes[0] & 0xfe) == 0xfc) continue;
            if (bytes.length == 4 && (bytes[0] == 0 || (bytes[0] & 255) >= 224
                    || (bytes[0] == 100 && (bytes[1] & 0xc0) == 64))) continue;
            addresses.add(address);
        }
        if (addresses.isEmpty()) throw new UnknownHostException();
        return addresses;
    }

    private boolean allowed(String host, String raw) throws IOException {
        if (host == null || raw == null || raw.length() > 1500) return false;
        if (hosts == null) {
            Set<String> names = new HashSet<>();
            try (BufferedReader input = new BufferedReader(new InputStreamReader(
                    getContext().getAssets().open("public/school-hosts.txt"), StandardCharsets.US_ASCII))) {
                String line;
                while ((line = input.readLine()) != null) names.add(line.trim());
            }
            hosts = names;
        }
        if (!hosts.contains(host)) return false;
        URI url = URI.create(raw);
        String name = url.getHost();
        String domain = host.startsWith("www.") ? host.substring(4) : host;
        return "https".equals(url.getScheme()) && name != null && name.equals(url.getRawAuthority())
            && (name.equals(domain) || name.endsWith("." + domain))
            && url.getRawQuery() == null && url.getRawFragment() == null && url.getPort() == -1
            && !url.getRawPath().matches("(?i).*(;|%2f|%5c|%00|%3[b-f]).*");
    }

    @PluginMethod
    public void read(PluginCall call) {
        String id = call.getString("id");
        String raw = call.getString("url");
        try {
            if (id == null || !id.matches("[0-9]{1,16}-[0-9]{1,12}") || pending.size() >= 4
                    || pending.containsKey(id) || !allowed(call.getString("host"), raw)) {
                call.reject("School page unavailable");
                return;
            }
            Request request = new Request.Builder().url(raw)
                .header("Accept", "text/html, application/xhtml+xml")
                .header("User-Agent", "SchoolWebsite/1.0").get().build();
            Call task = client.newCall(request);
            pending.put(id, task);
            task.enqueue(new Callback() {
                @Override public void onFailure(Call task, IOException error) {
                    pending.remove(id, task);
                    call.reject("School page unavailable");
                }

                @Override public void onResponse(Call task, Response response) {
                    try (Response page = response) {
                        JSObject result = new JSObject();
                        if (page.isRedirect()) {
                            // The application checks the redirect against the original school before reading it.
                            result.put("redirect", page.header("Location", ""));
                        } else {
                            ResponseBody body = page.body();
                            String type = page.header("Content-Type", "");
                            if (!page.isSuccessful() || body == null || body.contentLength() > LIMIT ||
                                    !type.matches("(?i)^(text/html|application/xhtml\\+xml)(\\s*;.*)?$")) {
                                throw new IOException();
                            }
                            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                            InputStream input = body.byteStream();
                            byte[] buffer = new byte[8192];
                            int count;
                            while ((count = input.read(buffer)) != -1) {
                                if (bytes.size() + count > LIMIT) throw new IOException();
                                bytes.write(buffer, 0, count);
                            }
                            result.put("contentType", type);
                            result.put("data", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                        }
                        call.resolve(result);
                    } catch (IOException | RuntimeException error) {
                        call.reject("School page unavailable");
                    } finally {
                        pending.remove(id, task);
                    }
                }
            });
        } catch (IOException | IllegalArgumentException error) {
            call.reject("School page unavailable");
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        Call task = pending.remove(call.getString("id", ""));
        if (task != null) task.cancel();
        call.resolve();
    }

    @Override protected void handleOnDestroy() {
        for (Call task : pending.values()) task.cancel();
        pending.clear();
        super.handleOnDestroy();
    }
}

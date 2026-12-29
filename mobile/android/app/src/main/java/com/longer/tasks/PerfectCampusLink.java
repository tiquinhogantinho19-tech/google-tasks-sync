package com.longer.tasks;

import java.net.URI;
import java.util.Locale;

final class PerfectCampusLink {
    private PerfectCampusLink() {}

    static boolean accepts(String value) {
        if (value == null || value.isEmpty()) return false;
        try {
            URI uri = URI.create(value);
            if (uri.getHost() == null || uri.getRawUserInfo() != null) return false;
            String scheme = uri.getScheme();
            int port = uri.getPort();
            if ("wanxiao".equalsIgnoreCase(scheme)) return port == -1;
            if ("https".equalsIgnoreCase(scheme)) {
                if (port != -1 && port != 443) return false;
            } else if ("http".equalsIgnoreCase(scheme)) {
                if (port != -1 && port != 80) return false;
            } else {
                return false;
            }
            String host = uri.getHost().toLowerCase(Locale.ROOT);
            return host.matches("(?:.+\\.)?(?:59wanmei|17wanxiao|wanxiao)\\.com");
        } catch (IllegalArgumentException ignored) {
            return false;
        }
    }
}

package com.longer.tasks;

import java.util.Locale;

/**
 * Resolves the real image MIME type from file magic bytes so Android system shares
 * with generic "image/*" or mismatched gallery metadata never send mislabeled data URLs
 * to strict vision / OCR APIs.
 */
final class SharedImageMime {
    private SharedImageMime() {}

    static String resolve(byte[] bytes, String declaredMime) {
        String sniffed = sniff(bytes);
        if (sniffed != null) return sniffed;
        if (declaredMime != null) {
            String clean = declaredMime.trim().toLowerCase(Locale.ROOT);
            int semi = clean.indexOf(';');
            if (semi >= 0) clean = clean.substring(0, semi).trim();
            if (clean.startsWith("image/") && !clean.endsWith("/*")) {
                return clean;
            }
        }
        return "image/png";
    }

    static String sniff(byte[] bytes) {
        if (bytes == null || bytes.length < 3) return null;
        int b0 = bytes[0] & 0xFF;
        int b1 = bytes[1] & 0xFF;
        int b2 = bytes[2] & 0xFF;

        // JPEG: FF D8 FF
        if (b0 == 0xFF && b1 == 0xD8 && b2 == 0xFF) {
            return "image/jpeg";
        }
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if (bytes.length >= 8
            && b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && (bytes[3] & 0xFF) == 0x47
            && (bytes[4] & 0xFF) == 0x0D && (bytes[5] & 0xFF) == 0x0A
            && (bytes[6] & 0xFF) == 0x1A && (bytes[7] & 0xFF) == 0x0A) {
            return "image/png";
        }
        // GIF87a / GIF89a
        if (bytes.length >= 6
            && b0 == 'G' && b1 == 'I' && b2 == 'F' && (bytes[3] & 0xFF) == '8'
            && ((bytes[4] & 0xFF) == '7' || (bytes[4] & 0xFF) == '9')
            && (bytes[5] & 0xFF) == 'a') {
            return "image/gif";
        }
        // WebP: RIFF....WEBP
        if (bytes.length >= 12
            && b0 == 'R' && b1 == 'I' && b2 == 'F' && (bytes[3] & 0xFF) == 'F'
            && (bytes[8] & 0xFF) == 'W' && (bytes[9] & 0xFF) == 'E'
            && (bytes[10] & 0xFF) == 'B' && (bytes[11] & 0xFF) == 'P') {
            return "image/webp";
        }
        // BMP: BM
        if (b0 == 'B' && b1 == 'M') {
            return "image/bmp";
        }
        return null;
    }

    static String extensionForMime(String mime) {
        if ("image/jpeg".equals(mime)) return ".jpg";
        if ("image/webp".equals(mime)) return ".webp";
        if ("image/gif".equals(mime)) return ".gif";
        if ("image/bmp".equals(mime)) return ".bmp";
        return ".png";
    }
}

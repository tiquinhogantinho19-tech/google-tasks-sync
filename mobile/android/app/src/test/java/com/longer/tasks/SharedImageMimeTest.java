package com.longer.tasks;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class SharedImageMimeTest {
    @Test
    public void detectsJpegEvenWhenDeclaredWildcardOrPng() {
        byte[] jpeg = new byte[] { (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0 };
        assertEquals("image/jpeg", SharedImageMime.resolve(jpeg, "image/*"));
        assertEquals("image/jpeg", SharedImageMime.resolve(jpeg, "image/png"));
        assertEquals(".jpg", SharedImageMime.extensionForMime("image/jpeg"));
    }

    @Test
    public void detectsPngWebpGifAndBmp() {
        byte[] png = new byte[] { (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
        byte[] webp = new byte[] { 'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'E', 'B', 'P' };
        byte[] gif = new byte[] { 'G', 'I', 'F', '8', '9', 'a' };
        byte[] bmp = new byte[] { 'B', 'M', 0x10 };
        assertEquals("image/png", SharedImageMime.resolve(png, "image/*"));
        assertEquals("image/webp", SharedImageMime.resolve(webp, "application/octet-stream"));
        assertEquals("image/gif", SharedImageMime.resolve(gif, null));
        assertEquals("image/bmp", SharedImageMime.resolve(bmp, "image/*"));
    }

    @Test
    public void fallsBackCleanlyForUnknownBytes() {
        byte[] unknown = new byte[] { 0x01, 0x02, 0x03, 0x04 };
        assertEquals("image/heic", SharedImageMime.resolve(unknown, "image/heic; charset=utf-8"));
        assertEquals("image/png", SharedImageMime.resolve(unknown, "image/*"));
        assertEquals("image/png", SharedImageMime.resolve(null, null));
    }
}

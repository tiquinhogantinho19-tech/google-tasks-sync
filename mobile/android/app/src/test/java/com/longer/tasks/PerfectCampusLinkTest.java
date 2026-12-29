package com.longer.tasks;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class PerfectCampusLinkTest {
    @Test
    public void acceptsOfficialLinksAndAppScheme() {
        assertTrue(PerfectCampusLink.accepts("https://course.59wanmei.com/course/shareCoursePreview?id=demo"));
        assertTrue(PerfectCampusLink.accepts("https://H5.17WANXIAO.COM:443/#/shareCoursePreview"));
        assertTrue(PerfectCampusLink.accepts("https://wanxiao.com/"));
        assertTrue(PerfectCampusLink.accepts("wanxiao://course/share?id=demo"));
    }

    @Test
    public void rejectsLookalikesAndMalformedLinks() {
        assertFalse(PerfectCampusLink.accepts(null));
        assertFalse(PerfectCampusLink.accepts("wanxiao://"));
        assertFalse(PerfectCampusLink.accepts("https://example.org/?next=course.59wanmei.com"));
        assertFalse(PerfectCampusLink.accepts("https://course.59wanmei.com.example.org"));
        assertFalse(PerfectCampusLink.accepts("https://notwanxiao.com"));
        assertFalse(PerfectCampusLink.accepts("https://user@course.59wanmei.com"));
        assertFalse(PerfectCampusLink.accepts("https://course.59wanmei.com:1234"));
        assertFalse(PerfectCampusLink.accepts("file://59wanmei.com/"));
    }
}

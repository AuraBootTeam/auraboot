package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

class DeliveryTest {
    @Test
    void retryOnlyExhaustedTransientAndActive() {
        var id = UUID.randomUUID();
        for (int n = 1; n <= 4; n++) {
            assertEquals(
                    n == 3,
                    ReportPortal.delivery(id, "INBOX", n, "FAILED", "TRANSIENT", null, true, false)
                            .retryable());
            assertFalse(
                    ReportPortal.delivery(id, "INBOX", n, "FAILED", "TRANSIENT", null, false, false)
                            .retryable());
        }
        var item = ReportPortal.delivery(id, "INBOX", 3, "FAILED", "raw error", null, true, false);
        assertEquals("EXECUTION", item.reason());
        assertFalse(item.retryable());
    }

    @Test
    void distinguishDeliveryFromRendering() {
        var id = UUID.randomUUID();
        assertTrue(
                ReportPortal.delivery(id, "WEBHOOK", 3, "FAILED", null, null, true, true)
                        .retryable());
        assertFalse(
                ReportPortal.delivery(id, "WEBHOOK", 3, "DENIED", null, null, true, true)
                        .retryable());
        var now = Instant.now();
        var item = ReportPortal.delivery(id, "WEBHOOK", 4, "ACCEPTED", null, now, true, true);
        assertFalse(item.retryable());
        assertEquals(now, item.receipt());
        assertNull(item.reason());
    }
}

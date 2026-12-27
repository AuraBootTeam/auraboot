package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.security.SecureRandom;
import java.time.Instant;
import java.util.*;

class RunProtocolTest {
    @Test
    void localBusinessDaysSkipHolidaysAndRejectUnreachableSchedules() {
        var start = Instant.parse("2026-12-18T00:00:00Z");
        assertEquals(
                Instant.parse("2026-12-22T00:00:00Z"),
                calendar(
                        "0 0 8 * * *",
                        "Asia/Shanghai",
                        start,
                        true,
                        List.of(java.time.LocalDate.parse("2026-12-21"))));
        assertEquals(
                Instant.parse("2026-12-18T13:00:00Z"),
                calendar("0 0 8 * * *", "America/New_York", start, true, List.of()));
        assertThrows(Problem.class, () -> calendar("0 0 8 * * SAT", "UTC", start, true, List.of()));
    }

    @Test
    void deliveryRequiresExplicitTrustedTransport() {
        assertFalse(ReportDispatch.enabled("", ""));
        assertFalse(ReportDispatch.enabled("http://internal.invalid/send", "enabled"));
        assertFalse(ReportDispatch.enabled("https://notify.invalid", ""));
        assertTrue(ReportDispatch.enabled("https://notify.invalid/send", "enabled"));
        assertTrue(ReportDispatch.enabled("http://127.0.0.1:8181/isolated", ""));
    }

    @Test
    void utcTriggerUsesBusinessZoneAndSkipsSpringGap() {
        var now = Instant.parse("2026-12-17T00:00:00Z");
        assertEquals(now.plusSeconds(86400), next("0 0 8 * * *", "Asia/Shanghai", now));
        assertEquals(
                Instant.parse("2026-03-09T06:30:00Z"),
                next("0 30 2 * * *", "America/New_York", Instant.parse("2026-03-08T00:00:00Z")));
        assertNull(next(null, "UTC", now));
    }

    @Test
    void rejectsInvalidKeysZonesAndUnboundedSchedules() {
        assertThrows(Problem.class, () -> key("x".repeat(101)));
        assertThrows(Problem.class, () -> format("html"));
        assertThrows(Problem.class, () -> next(null, "not-a-zone", Instant.now()));
        assertThrows(Problem.class, () -> next("* * * * * *", "UTC", Instant.now()));
        assertThrows(Problem.class, () -> next("0 0 0 30 2 *", "UTC", Instant.now()));
    }

    @Test
    void inputFingerprintIndependentOfParameterOrder() {
        var security = new RunSecurity(null, null, null, new ObjectMapper());
        var map = new LinkedHashMap<String, String>();
        map.put("y", "2");
        map.put("x", "1");
        assertEquals(hash(security.encode(map)), hash(security.encode(map.reversed())));
        map.put("x", "0");
        assertNotEquals(
                hash(security.encode(map)), hash(security.encode(Map.of("y", "2", "x", "1"))));
    }

    @Test
    void checkpointCannotBeReplayedAcrossRunsTenantsOrParts() {
        var crypto = new FieldEncryptionService();
        byte[] k = new byte[32];
        new SecureRandom().nextBytes(k);
        ReflectionTestUtils.setField(crypto, "base64Key", Base64.getEncoder().encodeToString(k));
        crypto.init();
        var security = new RunSecurity(null, null, crypto, new ObjectMapper());
        UUID run = UUID.randomUUID();
        var body = security.protect(3, run, "plan", "classified");
        assertFalse(body.contains("classified"));
        assertEquals("classified", security.open(3, run, "plan", body));
        assertThrows(Problem.class, () -> security.open(2, run, "plan", body));
        assertThrows(Problem.class, () -> security.open(3, UUID.randomUUID(), "plan", body));
        assertThrows(Problem.class, () -> security.open(3, run, "input", body));
        assertThrows(Problem.class, () -> security.open(3, run, "plan", "classified"));
    }
    @Test
    void transientTransportFailuresAreRetryableButDecisionsStayTerminal() {
        var transientFailure = new java.sql.SQLTransactionRollbackException();
        assertTrue(RuntimeWorker.retryable(new java.util.concurrent.CompletionException(
                new org.springframework.transaction.TransactionSystemException("rollback", transientFailure))));
        assertTrue(RuntimeWorker.retryable(new java.io.UncheckedIOException(new java.io.IOException())));
        assertFalse(RuntimeWorker.retryable(new org.springframework.security.access.AccessDeniedException(
                "denied", transientFailure)));
        assertFalse(RuntimeWorker.retryable(new RunProtocol.Problem(409, "FENCED")));
        assertFalse(RuntimeWorker.retryable(new IllegalArgumentException("invalid", transientFailure)));
    }

    @Test
    void rateLimitIsTerminalAndDistinctFromInvalidInput() {
        var limit = new com.auraboot.framework.meta.exception.NamedQueryRateLimitException("orders", 60);
        assertFalse(RuntimeWorker.retryable(limit));
        assertEquals("QUERY_RATE_LIMIT", RuntimeWorker.failureCode(limit, false));
        assertEquals("DENIED", RuntimeWorker.failureCode(
                new org.springframework.security.access.AccessDeniedException("private"), false));
    }
}

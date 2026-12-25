package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import org.junit.jupiter.api.Test;

class DatasetCertificationTest {
    private final Instant now = Instant.parse("2026-01-01T00:00:00Z");

    @Test
    void watermarkExpiresAtExclusiveBoundaryRegardlessOfPublication() {
        assertEquals("CURRENT", SharedDatasets.freshness(now.minusSeconds(3599), 1, now));
        assertEquals("STALE", SharedDatasets.freshness(now.minusSeconds(3600), 1, now));
        assertEquals("UNKNOWN", SharedDatasets.freshness(null, 1, now));
    }

    @Test
    void rejectsIncompleteOrFutureAttestationsButAllowsWithdrawal() {
        for (var invalid : java.util.List.of(
                new SharedDatasets.DatasetCertification(0, true, " ", "row", now, 24),
                new SharedDatasets.DatasetCertification(0, true, "ops", "", now, 24),
                new SharedDatasets.DatasetCertification(0, true, "ops", "row", now, 0),
                new SharedDatasets.DatasetCertification(0, true, "ops", "row", now.plusSeconds(1), 24),
                new SharedDatasets.DatasetCertification(-1, false, null, null, null, 0))) {
            assertThrows(RunProtocol.Problem.class, () -> SharedDatasets.validateDecision(invalid, now));
        }
        SharedDatasets.validateDecision(new SharedDatasets.DatasetCertification(
                0, true, "ops", "order", now, 24), now);
        SharedDatasets.validateDecision(new SharedDatasets.DatasetCertification(
                1, false, null, null, null, 0), now);
    }
}

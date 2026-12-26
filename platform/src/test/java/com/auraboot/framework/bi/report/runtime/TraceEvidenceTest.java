package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.TraceEvidence.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

class TraceEvidenceTest {
    @Test
    void boundedReplay() {
        inputs(128);
        results(512);
        assertEquals(
                "TRACE_INPUT_LIMIT",
                assertThrows(RunProtocol.Problem.class, () -> inputs(129)).getMessage());
        assertEquals(
                "TRACE_OUTPUT_LIMIT",
                assertThrows(RunProtocol.Problem.class, () -> results(513)).getMessage());
    }

    @Test
    void overlappingSourcesAreNotSharesEvenWhenResidualIsZero() {
        var row = Map.<String, Object>of("_impact", "183");
        var total = new BigDecimal("183.00");
        assertEquals(MARGINAL, classify(false, "sum", total, List.of(row, row)));
        assertEquals(MARGINAL, classify(false, "sum", total, List.of(row)));
        assertEquals(MARGINAL, classify(true, "avg", total, List.of(row)));
        assertEquals(INSUFFICIENT, classify(true, "sum", total, List.of(row, row)));
        assertEquals(INSUFFICIENT, classify(true, "sum", total, List.of(Map.of())));
        assertEquals(
                ADDITIVE,
                classify(
                        true,
                        "sum",
                        new BigDecimal("183.000000000000000001"),
                        List.of(row, Map.of("_impact", "0.000000000000000001"))));
    }
}

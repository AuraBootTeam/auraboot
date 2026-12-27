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

    @Test
    void verificationKeepsScaleAndSignedChangeWithoutFloatingPoint() {
        var result = verify("9007199254740993.000000000000000001", "9007199254740993");
        assertEquals("-0.000000000000000001", result.get("delta"));
        assertEquals("0", verify("0.00", "0").get("delta"));
        assertEquals("3.25", verify("-4", "-0.75").get("delta"));
    }

    @Test
    void keepsTaskIdentityWithinTheSelectedReleaseGroupAndMetric() {
        var json = new com.fasterxml.jackson.databind.ObjectMapper();
        var ds = json.createObjectNode();
        ds.putObject("source").put("kind", "shared").put("code", "orders").put("version", 1);
        ds.putArray("filters").addObject().put("field", "region")
                .putObject("value").put("kind", "literal").put("value", "East");
        ds.putObject("_trace").put("op", "sum").put("field", "amount");
        String original = ReportActions.scopedModel("orders", ds);
        assertEquals(original, ReportActions.scopedModel("orders", ds.deepCopy()));
        var changed = ds.deepCopy();
        changed.withObject("/_trace").put("op", "avg");
        assertNotEquals(original, ReportActions.scopedModel("orders", changed));
        ds.withObject("/filters/0/value").put("value", "West");
        assertNotEquals(original, ReportActions.scopedModel("orders", ds));
        ds.putObject("_instance").put("position", "1/2/1");
        var key = ReportActions.scopedModel("orders", ds);
        ds.withObject("/_instance").put("position", "1/3/1");
        assertNotEquals(key, ReportActions.scopedModel("orders", ds));
    }
}

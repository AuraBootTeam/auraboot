package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.TraceEvidence.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

class TraceEvidenceTest {
    @Test
    void reconcilesOnlyNamedPublishedSumsAtOneGrain() throws Exception {
        var group = new com.fasterxml.jackson.databind.ObjectMapper().readTree("""
                {"kind":"group","metrics":[{"id":"stock","label":"Count","op":"sum"},
                {"id":"ledger","label":"Ledger","op":"sum"}]}
                """);
        var steps = List.of(group);
        var row = Map.<String, Object>of("stock", new BigDecimal("325.01"), "ledger", 300);
        var rows = List.of(row);
        assertEquals(new Comparison("Count", "325.01", "Ledger", "300", "25.01"),
                compare(steps, rows, "stock", "sum"));
        assertEquals("-25.01", compare(steps, rows, "ledger", "sum").difference());
        assertNull(compare(steps, rows, "stock", "avg"));
        assertNull(compare(steps, rows, "hidden", "sum"));
        assertNull(compare(steps, List.of(row, row), "stock", "sum"));
        assertNull(compare(steps, List.of(Map.of("stock", 3)), "stock", "sum"));
        assertNull(compare(List.of(), rows, "stock", "sum"));
        ((com.fasterxml.jackson.databind.node.ArrayNode) group.get("metrics")).remove(1);
        assertNull(compare(steps, rows, "stock", "sum"));
    }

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

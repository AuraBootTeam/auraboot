package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class FormulaRunTest {
    final ObjectMapper mapper = new ObjectMapper();
    final FormulaRun.Store store = new FormulaRun.Store();
    final FormulaRun.Owner owner = new FormulaRun.Owner(1L, 2L, 3L, "sales");
    final JsonNode expr =
            mapper.readTree(
                    """
{"kind":"if","condition":{"kind":"binary","op":"gt","left":{"kind":"cell","cell":"qty"},"right":{"kind":"number","value":"0"}},
 "then":{"kind":"binary","op":"mul","left":{"kind":"cell","cell":"qty"},"right":{"kind":"cell","cell":"price"}},
 "else":{"kind":"number","value":"0"}}
""");

    FormulaRunTest() throws Exception {}

    BigDecimal calculate(FormulaRun run, String seller, int qty, int price) {
        var policy = mapper.createObjectNode();
        return run.evaluate(
                "sales",
                List.of(seller),
                List.of(),
                FormulaRun.signature(expr, policy, List.of("seller")),
                new ReportFormula(expr, policy),
                ref -> {
                    boolean unit = "price".equals(ref.path("cell").asText());
                    if (unit && qty <= 0) fail("Inactive branch requested");
                    return List.of(BigDecimal.valueOf(unit ? price : qty));
                });
    }

    @Test
    void incrementalMatchesFullWithLazyBranchAndDeletes() {
        var cold = new FormulaRun(store, owner, null, null);
        assertEquals(BigDecimal.ZERO, calculate(cold, "a", 0, 50));
        calculate(cold, "b", 3, 10);
        calculate(cold, "c", 1, 10);
        var old = cold.finish();
        assertEquals(3, old.evaluated());
        var hot = new FormulaRun(store, owner, old.run(), null);
        var full = new FormulaRun(store, owner, null, null);
        assertEquals(calculate(full, "a", 0, 100), calculate(hot, "a", 0, 100));
        assertEquals(calculate(full, "b", 3, 20), calculate(hot, "b", 3, 20));
        var stats = hot.finish();
        assertEquals(1, stats.reused());
        assertEquals(1, stats.evaluated());
        assertEquals(1, stats.removed());
        var switchBranch = new FormulaRun(store, owner, stats.run(), null);
        assertEquals(BigDecimal.valueOf(100), calculate(switchBranch, "a", 1, 100));
        assertEquals(1, switchBranch.finish().evaluated());
    }

    @Test
    void isolatesUsersAndReportsAndTracesOnlyExecutedNodes() {
        var run = new FormulaRun(store, owner, null, "sales");
        calculate(run, "a", 0, 0);
        var result = run.finish();
        var events = result.traces().getFirst().steps();
        assertEquals(
                List.of("/condition/left", "/condition/right", "/condition", "/else", ""),
                events.stream().map(FormulaRun.Event::pointer).toList());
        assertEquals("false", events.get(2).value());
        for (var other :
                List.of(
                        new FormulaRun.Owner(2L, 2L, 3L, "sales"),
                        new FormulaRun.Owner(1L, 2L, 4L, "sales"),
                        new FormulaRun.Owner(1L, 5L, 3L, "sales"),
                        new FormulaRun.Owner(1L, 2L, 3L, "test"))) {
            var denied = new FormulaRun(store, other, result.run(), null);
            calculate(denied, "a", 0, 0);
            assertFalse(denied.finish().resumed());
        }
    }

    @Test
    void directTextReferencesTrackGroupLabelsAcrossRuns() throws Exception {
        JsonNode alias = mapper.readTree("{\"kind\":\"cell\",\"cell\":\"region\"}");
        var formula = new ReportFormula(alias, alias);
        String previous = null;
        for (String region : List.of("East", "East", "North")) {
            var run = new FormulaRun(store, owner, previous, null);
            assertEquals(
                    region,
                    run.evaluateValue(
                            "caption",
                            List.of(),
                            List.of(),
                            "same",
                            formula,
                            ref -> new Lookup.Table(1, 1, List.of(region))));
            var stats = run.finish();
            assertEquals(previous != null && region.equals("East") ? 1 : 0, stats.reused());
            previous = stats.run();
        }
    }
}

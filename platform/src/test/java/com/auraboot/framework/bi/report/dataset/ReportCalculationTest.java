package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;

class ReportCalculationTest {
    private static final ObjectMapper JSON = new ObjectMapper();
    private final ReportFormula.Scope scope =
            new ReportFormula.Scope() {
                public BigDecimal measure(String id) {
                    return BigDecimal.valueOf(5);
                }

                public List<BigDecimal> resolve(JsonNode n) {
                    return Arrays.asList(null, BigDecimal.ZERO, BigDecimal.TEN);
                }
            };

    private BigDecimal run(String expr) throws Exception {
        return new ReportFormula(
                        JSON.readTree(expr),
                        JSON.readTree(
                                """
                                {"rounding":"halfEven","divisionByZero":"error"}
                                """))
                .evaluate(scope);
    }

    @Test
    void lazyBranchesAndBankersRounding() throws Exception {
        assertEquals(
                new BigDecimal("0.12"),
                run(
                        """
{"kind":"if","condition":{"kind":"binary","op":"eq","left":{"kind":"measure","measure":"x"},"right":{"kind":"number","value":"5.00"}},
"then":{"kind":"round","value":{"kind":"abs","value":{"kind":"number","value":"-0.125"}},"scale":2},
"else":{"kind":"binary","op":"div","left":{"kind":"number","value":"4"},"right":{"kind":"number","value":"0"}}}
"""));
    }

    @Test
    void setsIgnoreNullButCountZero() throws Exception {
        for (var e :
                Map.of("sum", "10", "avg", "5", "count", "2", "min", "0", "max", "10").entrySet())
            assertEquals(
                    new BigDecimal(e.getValue()),
                    run(
                            """
                            {"kind":"reduce","op":"%s","over":{"kind":"cell","cell":"value"}}
                            """
                                    .formatted(e.getKey())));
    }

    @Test
    void rejectsInvalidScalarAndZeroDenominator() {
        assertThrows(
                BusinessException.class,
                () ->
                        run(
                                """
                                {"kind":"cell","cell":"value"}
                                """));
        assertThrows(
                BusinessException.class,
                () ->
                        run(
                                """
{"kind":"binary","op":"div","left":{"kind":"number","value":"1"},"right":{"kind":"number","value":"0"}}
"""));
        assertThrows(
                BusinessException.class,
                () ->
                        run(
                                """
{"kind":"if","condition":{"kind":"number","value":"1"},"then":{"kind":"number","value":"1"},"else":{"kind":"number","value":"2"}}
"""));
    }

    private ReportCalendar calendar(int limit) throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/reconciliation.cellgrid.json")) {
            JsonNode doc = JSON.readTree(in);
            ((com.fasterxml.jackson.databind.node.ObjectNode) doc.path("execution"))
                    .put("maxWindow", limit);
            var plan = ReportCompiler.compile(doc);
            return new ReportCalendar(
                    plan,
                    DatasetValues.parameters(doc.path("parameters"), Map.of()),
                    new DatasetReducer(plan, 100));
        }
    }

    private Map<String, Object> sale(String seller, String month, int amount) {
        return Map.of(
                "regionId",
                "R1",
                "sellerId",
                seller,
                "month",
                LocalDate.parse(month + "-01"),
                "actual",
                amount);
    }

    @Test
    void visibleKeysOnlyAndNoHistoryReuse() throws Exception {
        var a = calendar(4096);
        a.accept("sales", sale("A", "2026-11", 120), false);
        a.accept("sales", sale("A", "2025-11", 100), true);
        a.accept("sales", sale("B", "2025-11", 80), true);
        var grid = a.finish();
        assertEquals(List.of("2026-09", "2026-10", "2026-11"), grid.months());
        assertEquals(1, grid.rows().size());
        assertEquals(List.of("0.2"), grid.rows().getFirst().windows().get("yoy"));
        var afterRevocation = calendar(4096);
        afterRevocation.accept("sales", sale("A", "2026-11", 120), false);
        assertNull(afterRevocation.finish().rows().getFirst().windows().get("yoy").getFirst());
    }

    @Test
    void missingMonthDoesNotBorrowPreviousVisibleMonth() throws Exception {
        var c = calendar(4096);
        c.accept("sales", sale("A", "2026-09", 80), false);
        c.accept("sales", sale("A", "2026-11", 120), false);
        c.accept("sales", sale("B", "2026-11", 120), false);
        c.accept("sales", sale("C", "2026-11", 110), false);
        var output = c.finish().rows();
        assertNull(output.getFirst().windows().get("mom").getFirst());
        assertEquals(List.of("80"), output.getFirst().windows().get("priorVisible"));
        assertEquals(List.of("3"), output.getLast().windows().get("position"));
    }

    @Test
    void noPartialWindowsAtLimit() throws Exception {
        var c = calendar(3);
        c.accept("sales", sale("A", "2026-09", 80), false);
        assertThrows(
                BusinessException.class, () -> c.accept("sales", sale("B", "2026-09", 20), false));
    }
}

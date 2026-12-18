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

    private ReportCalendar frames(int width, int startMonth) throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/reconciliation.cellgrid.json")) {
            var doc = JSON.readTree(in);
            for (var cell : doc.at("/layout/cells")) {
                var operation = cell.at("/content/operation");
                if (!operation.has("months")) continue;
                var op = (com.fasterxml.jackson.databind.node.ObjectNode) operation;
                if ("mom".equals(cell.path("id").asText())) {
                    op.removeAll().put("op", "movingAverage").put("months", width);
                } else {
                    op.removeAll().put("op", "yearToDate").put("startMonth", startMonth);
                }
            }
            var plan = ReportCompiler.compile(doc);
            var params = DatasetValues.parameters(doc.path("parameters"), Map.of());
            return new ReportCalendar(plan, params, new DatasetReducer(plan, 100));
        }
    }

    @Test
    void rollingAverageCountsMonthsIncludingZeroAndSkipsMissingMonths() throws Exception {
        var c = frames(5, 10);
        c.accept("sales", sale("A", "2026-09", 0), false);
        c.accept("sales", sale("A", "2026-11", 10), false);
        c.accept("sales", sale("A", "2026-11", 30), false);
        c.accept("sales", sale("A", "2026-07", 20), true);
        c.accept("sales", sale("A", "2026-06", 999), true);
        c.accept("sales", sale("Hidden", "2026-07", 999), true);
        var grid = c.finish();
        assertEquals(1, grid.rows().size());
        var row = grid.rows().getFirst();
        assertEquals(Arrays.asList("0", null, "40"), row.values());
        assertEquals(List.of("20"), row.windows().get("mom"));
        assertEquals(List.of("40"), row.windows().get("yoy"));
    }

    @Test
    void fiscalYearReadsOnlyRequiredHistoryAcrossJanuary() throws Exception {
        for (int first = 1; first <= 12; first++) {
            var c = frames(1, first);
            c.accept("sales", sale("A", "2026-09", 1), false);
            var history = c.history("sales", Map.of());
            int span = Math.floorMod(11 - first, 12);
            if (span < 3) assertTrue(history.isEmpty());
            else {
                var range = (Map<?, ?>) history.get("period");
                assertEquals(LocalDate.of(first == 12 ? 2025 : 2026, first, 1), range.get("start"));
                assertEquals(LocalDate.of(2026, 8, 31), range.get("end"));
            }
            c.accept("sales", sale("A", "2025-12", 5), true);
            c.accept("sales", sale("A", "2026-01", 8), true);
            var result = c.finish().rows().getFirst().windows();
            assertNull(result.get("mom").getFirst());
            assertEquals(
                    first == 12 ? "14" : first == 1 ? "9" : first <= 9 ? "1" : null,
                    result.get("yoy").getFirst());
        }
    }

    @Test
    void invalidCalendarFrameParametersFailCompilation() {
        assertThrows(ReportCompiler.Failure.class, () -> frames(0, 1));
        assertThrows(ReportCompiler.Failure.class, () -> frames(37, 1));
        assertThrows(ReportCompiler.Failure.class, () -> frames(1, 0));
        assertThrows(ReportCompiler.Failure.class, () -> frames(1, 13));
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

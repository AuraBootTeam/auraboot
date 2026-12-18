package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.io.*;
import java.math.BigDecimal;
import java.util.*;

class ArrayFunctionsTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final FormulaRun.Store cache = new FormulaRun.Store();

    private ObjectNode book() throws IOException {
        try (var in = getClass().getResourceAsStream("/report/v2.1/arrays.cellgrid.json")) {
            return (ObjectNode) mapper.readTree(in);
        }
    }

    record Run(List<ReportInstances.Cell> cells, FormulaRun.Stats stats) {}

    private Run run(JsonNode doc, String previous) {
        var plan = ReportCompiler.compile(doc);
        var sheets = SheetExecution.split(plan, Map.of(), 1000);
        assertEquals(3, sheets.size());
        var run =
                new FormulaRun(cache, new FormulaRun.Owner(1L, 2L, 3L, "dynamic"), previous, null);
        return new Run(SheetExecution.compute(plan, sheets, run, null), run.finish());
    }

    @Test
    void sortExpandedExternalMeasuresThenSumSpill() throws IOException {
        ObjectNode doc;
        try (var in = getClass().getResourceAsStream("/report/v2.1/lookup.cellgrid.json")) {
            doc = (ObjectNode) mapper.readTree(in);
        }
        var range = doc.at("/layout/cells/4/content/expr/over");
        var anchor = (ObjectNode) doc.at("/layout/cells/5");
        anchor.putObject("content")
                .put("kind", "formula")
                .putObject("expr")
                .put("kind", "array")
                .put("op", "sort")
                .put("order", -1)
                .set("input", range);
        var ref = (ObjectNode) range.path("start").deepCopy();
        ref.put("cell", anchor.path("id").asText()).put("spill", true);
        var total = (ObjectNode) doc.at("/layout/cells/6");
        total.putObject("content")
                .put("kind", "formula")
                .putObject("expr")
                .put("kind", "reduce")
                .put("op", "sum")
                .set("over", ref);
        var plan = ReportCompiler.compile(doc);
        var sheets = SheetExecution.split(plan, Map.of(), 1000);
        assertEquals(2, sheets.size());
        for (var sheet : sheets) {
            String ds = sheet.name.equals("Targets") ? "regional" : "main";
            assertEquals(Set.of(ds), sheet.reads);
            for (String key : List.of("West", "East")) {
                Map<String, Object> row =
                        Map.of(
                                "e2et_order_remark",
                                key,
                                "e2et_order_amount",
                                BigDecimal.valueOf(
                                        ds.equals("main") ? 100 : key.equals("East") ? 400 : 310));
                sheet.reducer.accept(ds, List.of("e2et_order_remark"), row);
                sheet.instances.add(ds, row);
            }
        }
        var cells = SheetExecution.compute(plan, sheets, null, null);
        var actual = new HashMap<String, String>();
        for (var c : cells) actual.put(c.id(), c.value());
        assertEquals("400", actual.get(anchor.path("id").asText()));
        assertEquals("310", actual.get(anchor.path("id").asText() + "#1#0"));
        assertEquals("710", actual.get(total.path("id").asText()));
    }

    @Test
    void resizeAndRestore() throws IOException {
        var doc = book();
        var cold = run(doc, null);
        assertEquals(6, cold.cells.stream().filter(c -> c.id().contains("#")).count());
        assertTrue(cold.cells.stream().anyMatch(c -> "995".equals(c.value())));
        assertEquals(3, PaperLayout.render(doc, cold.cells, "test", null).pages().size());
        var hot = run(doc, cold.stats.run());
        assertEquals(4, hot.stats.reused());
        ((ObjectNode) doc.at("/layout/cells/5/content")).put("value", "300");
        var changed = run(doc, hot.stats.run());
        assertEquals(run(doc, null).cells, changed.cells);
        assertTrue(changed.cells.stream().anyMatch(c -> "735".equals(c.value())));
        assertEquals(4, changed.cells.stream().filter(c -> c.id().contains("#")).count());
    }

    @Test
    void nonLeadingValueInvalidatesDownstreamSum() throws IOException {
        var doc = book();
        var cold = run(doc, null);
        for (var cell : doc.at("/layout/tabs/0/layout/cells"))
            if ("260".equals(cell.at("/content/value").asText()))
                ((ObjectNode) cell.path("content")).put("value", "265");
        var hot = run(doc, cold.stats.run());
        assertEquals(run(doc, null).cells, hot.cells);
        assertTrue(hot.cells.stream().anyMatch(c -> "1000".equals(c.value())));
    }

    @Test
    void boundsAndBlocked() throws IOException {
        var doc = book();
        ((ObjectNode) doc.at("/layout/cells/4")).put("row", doc.at("/layout/rows/7/id").asText());
        assertThrows(BusinessException.class, () -> run(doc, null));
        var other = book();
        ((ObjectNode) other.at("/layout/cells/7"))
                .put("row", other.at("/layout/rows/2/id").asText())
                .put("column", other.at("/layout/columns/1/id").asText());
        assertThrows(BusinessException.class, () -> run(other, null));
    }

    @Test
    void horizontalFilterAndLazyFallback() {
        var a = new Lookup.Table(2, 2, List.of("East", "West", "A", "B"));
        var m = new Lookup.Table(1, 2, List.of(BigDecimal.ONE, BigDecimal.ZERO));
        assertEquals(
                List.of("East", "A"),
                ArrayFunctions.filter(a, m, "eq", BigDecimal.ONE, () -> fail()).values());
        assertEquals(
                List.of("empty"),
                ArrayFunctions.filter(a, m, "gt", BigDecimal.TEN, () -> "empty").values());
        assertThrows(
                BusinessException.class, () -> ArrayFunctions.filter(a, a, "eq", "West", null));
    }

    @Test
    void uniqueOnceAndStableColumnOrder() {
        var src =
                new Lookup.Table(
                        2,
                        3,
                        List.of(
                                "a",
                                "B",
                                "A",
                                BigDecimal.ONE,
                                BigDecimal.TEN,
                                new BigDecimal("1.0")));
        var expr =
                mapper.createObjectNode()
                        .put("byColumn", true)
                        .put("op", "unique")
                        .put("once", true);
        assertEquals(List.of("B", BigDecimal.TEN), ArrayFunctions.transform(expr, src).values());
        expr.put("op", "sort").put("index", 2).put("order", -1);
        assertEquals(
                List.of("B", "a", "A"), ArrayFunctions.transform(expr, src).values().subList(0, 3));
    }
}

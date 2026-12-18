package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.io.*;
import java.math.*;
import java.util.*;

class LookupTest {
    private static Object apply(String op, Object... args) {
        Lookup.validate(op, args.length);
        return Lookup.apply(op, args.length, i -> args[i], MathContext.DECIMAL128);
    }

    private static BigDecimal n(int i) {
        return BigDecimal.valueOf(i);
    }

    private static Lookup.Table column(Object... values) {
        return new Lookup.Table(values.length, 1, Arrays.asList(values));
    }

    private final Lookup.Table regions = column("East", "West", "East");
    private final Lookup.Table values = column(n(325), n(285), n(295));

    @Test
    void exactApproximateAndReverseSearch() {
        var rows = new Lookup.Table(3, 2, List.of("East", n(325), "West", n(285), "East", n(295)));
        assertEquals(n(325), apply("vlookup", "e?st", rows, n(2), n(0)));
        assertEquals(n(295), apply("xlookup", "East", regions, values, n(0), n(0), n(-1)));
        assertEquals(n(285), apply("index", values, apply("match", "W*", regions, n(0))));
        assertEquals("missing", apply("xlookup", "North", regions, values, "missing"));
        assertEquals(n(2), apply("match", n(17), column(n(30), n(20), n(10)), n(-1)));
        assertEquals(
                n(285),
                apply("xlookup", n(17), column(n(10), n(20), n(30)), values, n(0), n(1), n(2)));
        assertEquals(
                n(295),
                apply("xlookup", n(17), column(n(30), n(20), n(10)), values, n(0), n(-1), n(-2)));
    }

    @Test
    void rejectsBoundsAndDimensionMismatches() {
        assertThrows(BusinessException.class, () -> apply("index", regions, n(0)));
        assertThrows(BusinessException.class, () -> apply("match", "North", regions, n(0)));
        assertThrows(
                BusinessException.class,
                () -> apply("sumifs", values, new Lookup.Table(1, 3, regions.values()), "East"));
        assertThrows(
                BusinessException.class, () -> apply("xlookup", "East", regions, column(n(1))));
        assertThrows(BusinessException.class, () -> apply("vlookup", "East", regions));
    }

    @Test
    void multipleCriteriaAndBlanks() {
        assertEquals(n(620), apply("sumifs", values, regions, "e*", values, ">=295"));
        assertEquals(n(295), apply("sumifs", values, regions, "<>West", values, "<300"));
        assertEquals(n(285), apply("sumifs", values, column("a", null, "b"), ""));
        assertEquals(n(0), apply("sumifs", values, regions, "<>*"));
    }

    private final FormulaRun.Store cache = new FormulaRun.Store();

    record Run(List<ReportInstances.Cell> cells, FormulaRun.Stats stats) {}

    private Run run(JsonNode doc, int east, String previous) {
        var plan = ReportCompiler.compile(doc);
        var reducer = new DatasetReducer(plan, 1000);
        var instances = new ReportInstances(plan, reducer, Map.of());
        var calc =
                new FormulaRun(cache, new FormulaRun.Owner(1L, 2L, 3L, "lookup"), previous, null);
        for (String ds : List.of("main", "regional")) {
            boolean sales = ds.equals("main");
            for (String key : sales ? List.of("East", "West") : List.of("West", "East")) {
                Map<String, Object> row =
                        Map.of(
                                "e2et_order_remark",
                                key,
                                "e2et_order_amount",
                                n(key.equals("East") ? (sales ? 325 : east) : (sales ? 285 : 310)));
                reducer.accept(ds, List.of("e2et_order_remark"), row);
                instances.add(ds, row);
            }
        }
        var cells =
                instances.finish(
                        reducer.finish(),
                        new ReportCalendar.Grid(List.of(), List.of()),
                        calc,
                        null);
        return new Run(cells, calc.finish());
    }

    @Test
    void isolatesSameNamedFieldsAndRechecksAuthorizedProjections() throws Exception {
        ObjectNode doc;
        try (var in = getClass().getResourceAsStream("/report/v2.1/lookup.cellgrid.json")) {
            doc = (ObjectNode) new ObjectMapper().readTree(in);
        }
        var cold = run(doc, 400, null);
        var amounts = cold.cells.stream().map(ReportInstances.Cell::value).toList();
        assertTrue(amounts.containsAll(List.of("75", "25", "710", "725")), amounts.toString());
        var hot = run(doc, 450, cold.stats.run());
        assertEquals(run(doc, 450, null).cells, hot.cells);
        assertEquals(5, hot.stats.evaluated());
        assertEquals(1, hot.stats.reused());
        assertTrue(hot.cells.stream().anyMatch(c -> "125".equals(c.value())));
        var paper = PaperLayout.render(doc, hot.cells, "test", null);
        assertEquals(2, paper.pages().size());
        try (var book =
                new org.apache.poi.xssf.usermodel.XSSFWorkbook(
                        new ByteArrayInputStream(
                                com.auraboot.framework.bi.report.layout.GridWorkbook.render(
                                        paper)))) {
            var sheet = book.getSheetAt(0);
            assertTrue(
                    sheet.getRow(0)
                            .getCell(2)
                            .getCellFormula()
                            .contains("XLOOKUP(A1,'Targets'!A1:A2,'Targets'!B1:B2"));
            assertTrue(sheet.getRow(1).getCell(2).getCellFormula().contains("XLOOKUP(A2,"));
            assertEquals("(C2-B2)", sheet.getRow(1).getCell(3).getCellFormula());
            assertEquals("SUM('Targets'!B1:B2)", sheet.getRow(3).getCell(1).getCellFormula());
        }
        var active = (ObjectNode) doc.get("layout");
        var other = (ObjectNode) active.at("/tabs/0/layout");
        active.remove("tabs");
        other.putArray("tabs").addObject().set("layout", active);
        ((ObjectNode) other.at("/tabs/0")).set("page", doc.path("page").deepCopy());
        doc.set("layout", other);
        assertEquals(cold.cells, run(doc, 400, null).cells);
        other.put("dataset", "main");
        assertThrows(ReportCompiler.Failure.class, () -> ReportCompiler.compile(doc));
    }
}

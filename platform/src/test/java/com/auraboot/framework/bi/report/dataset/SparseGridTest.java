package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.io.*;
import java.math.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

class SparseGridTest {
    private final List<Map<String, Object>> data = new ArrayList<>();
    private final ObjectNode doc;
    private final FormulaRun.Store cache = new FormulaRun.Store();

    SparseGridTest() throws IOException {
        try (var in = getClass().getResourceAsStream("/report/v2.1/budget.cellgrid.json")) {
            doc = (ObjectNode) new ObjectMapper().readTree(in);
        }
        try (var in = getClass().getResourceAsStream("/report/v2.1/monthlySellerBudget.csv");
                var reader =
                        new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            reader.lines().skip(1).forEach(this::append);
        }
    }

    private void append(String raw) {
        var row = new LinkedHashMap<String, Object>();
        var parts = raw.split(",");
        int i = 0;
        for (var field : doc.at("/datasets/0/fields")) {
            row.put(
                    field.get("id").asText(),
                    DatasetValues.typed(parts[i++], field.get("type").asText()));
        }
        data.add(row);
    }

    record Result(List<ReportInstances.Cell> cells, FormulaRun.Stats stats) {
        List<ReportInstances.Cell> byId(String id) {
            return cells.stream().filter(x -> x.id().equals(id)).toList();
        }

        String scalar(String id) {
            return byId(id).getFirst().value();
        }
    }

    private Result run(String previous) {
        var plan = ReportCompiler.compile(doc);
        var reducer = new DatasetReducer(plan, 1000);
        var grid = new ReportInstances(plan, reducer, Map.of());
        var calc =
                new FormulaRun(cache, new FormulaRun.Owner(1L, 2L, 3L, "budget"), previous, null);
        for (var row : data) {
            reducer.accept("sales", List.of("regionId", "sellerId", "month"), row);
            grid.add("sales", row);
        }
        var result =
                grid.finish(
                        reducer.finish(),
                        new ReportCalendar.Grid(List.of(), List.of()),
                        calc,
                        null);
        return new Result(result, calc.finish());
    }

    @Test
    void appendReparentAndRemoveMatchFullByInstance() {
        Result base = run(null);
        assertEquals(63, base.byId("sales").size());
        assertEquals("3512", base.scalar("allSales"));
        append("R1,华东,S01,沈宁,2026-12-01,100,100,55,1");
        ((ObjectNode) doc.at("/parameters/0/default")).put("end", "2026-12-31");
        var december = run(base.stats.run());
        assertEquals(run(null).cells, december.cells);
        assertEquals(84, december.byId("sales").size());
        assertEquals(20, december.byId("sales").stream().filter(c -> c.value() == null).count());
        assertEquals("3612", december.scalar("allSales"));
        assertEquals("3490", december.scalar("allPlan"));
        assertTrue(december.stats.reused() > 0);
        assertTrue(december.stats.evaluated() > 0);
        var plan = PaperLayout.render(doc, december.cells, "test", null);
        assertEquals(10, plan.pages().getFirst().widths().size());
        for (var row : data) if (row.get("sellerId").equals("S01")) row.put("regionId", "R2");
        var moved = run(december.stats.run());
        assertEquals(run(null).cells, moved.cells);
        assertTrue(moved.stats.removed() > 0);
        assertFalse(
                moved.byId("sales").stream().anyMatch(c -> c.row().equals(List.of("R1", "S01"))));
        data.removeLast();
        var old = run(moved.stats.run());
        assertEquals(run(null).cells, old.cells);
        assertEquals(63, old.byId("sales").size());
        assertEquals("3512", old.scalar("allSales"));
        assertFalse(run("missing-watermark").stats.resumed());
    }
}

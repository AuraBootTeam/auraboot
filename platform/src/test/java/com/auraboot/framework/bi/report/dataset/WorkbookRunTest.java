package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.layout.GridWorkbook;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.*;
import java.util.*;

class WorkbookRunTest {
    private final FormulaRun.Store cache = new FormulaRun.Store();

    record Result(List<ReportInstances.Cell> cells, FormulaRun.Stats stats) {}

    private Result run(JsonNode doc, String previous) {
        var plan = ReportCompiler.compile(doc);
        var reducer = new DatasetReducer(plan, 1000);
        var grid = new ReportInstances(plan, reducer, Map.of());
        var calc =
                new FormulaRun(cache, new FormulaRun.Owner(1L, 2L, 3L, "quarter"), previous, null);
        var result =
                grid.finish(
                        reducer.finish(),
                        new ReportCalendar.Grid(List.of(), List.of()),
                        calc,
                        null);
        return new Result(result, calc.finish());
    }

    @Test
    void exportedFormulasMatchRuntimeAndIncrementalRecalculation() throws Exception {
        JsonNode doc;
        try (var in = getClass().getResourceAsStream("/report/v2.1/quarterly.cellgrid.json")) {
            doc = new ObjectMapper().readTree(in);
        }
        var base = run(doc, null);
        var paper = PaperLayout.render(doc, base.cells(), "book", null);
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(GridWorkbook.render(paper)))) {
            assertEquals(2, book.getNumberOfSheets());
            var evaluator = book.getCreationHelper().createFormulaEvaluator();
            int formulas = 0;
            for (var sheet : book)
                for (var row : sheet)
                    for (var c : row)
                        if (c.getCellType() == CellType.FORMULA) {
                            assertEquals(
                                    c.getNumericCellValue(),
                                    evaluator.evaluate(c).getNumberValue(),
                                    1e-10);
                            formulas++;
                        }
            assertEquals(15, formulas);
            book.getSheetAt(1).getRow(2).getCell(1).setCellValue(525);
            evaluator.clearAllCachedResultValues();
            assertEquals(
                    2024,
                    evaluator.evaluate(book.getSheetAt(0).getRow(2).getCell(1)).getNumberValue());
        }
        for (var c : doc.at("/layout/cells"))
            if (c.at("/content/value").asText().equals("425"))
                ((ObjectNode) c.path("content")).put("value", "525");
        var edited = run(doc, base.stats().run());
        assertTrue(edited.stats().resumed());
        assertTrue(edited.stats().reused() > 0);
        assertTrue(edited.stats().evaluated() > 0);
        assertEquals(run(doc, null).cells(), edited.cells());
        assertTrue(edited.cells().stream().anyMatch(c -> "2024".equals(c.value())));
    }

    @Test
    void coldExecutionAndDesignerAgreeOnCrossSheetTextAliases() throws Exception {
        JsonNode doc;
        try (var in = getClass().getResourceAsStream("/report/v2.1/quarterly.cellgrid.json")) {
            doc = new ObjectMapper().readTree(in);
        }
        var src = doc.at("/layout/cells/5");
        var dst = (ObjectNode) doc.at("/layout/tabs/0/layout/cells/5");
        dst.putObject("content")
                .put("kind", "formula")
                .putObject("expr")
                .put("kind", "cell")
                .put("cell", src.path("id").asText())
                .put("rowMode", "absolute")
                .put("columnMode", "absolute");
        var plan = ReportCompiler.compile(doc);
        var reducer = new DatasetReducer(plan, 1000);
        var cells =
                new ReportInstances(plan, reducer, Map.of())
                        .finish(
                                reducer.finish(),
                                new ReportCalendar.Grid(List.of(), List.of()),
                                null,
                                null);
        assertEquals(
                "杭州",
                cells.stream()
                        .filter(c -> c.id().equals(dst.path("id").asText()))
                        .findFirst()
                        .orElseThrow()
                        .value());
        assertEquals(cells, run(doc, null).cells());
    }
}

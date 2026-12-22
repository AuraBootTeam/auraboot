package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.*;

import static org.junit.jupiter.api.Assertions.*;

import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.xssf.usermodel.*;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.*;

class WorkbookChartsTest {
    private GridArtwork.Source source(String id) {
        return new GridArtwork.Source(id, List.of(), List.of());
    }

    private Box box(String id) {
        return new Box(id, List.of(), List.of(), 0, 1, 1, null, null);
    }

    @Test
    void sparseAndRepeatedSourcesKeepNativeChartAndBlankGaps() throws Exception {
        var bytes = new ByteArrayOutputStream();
        try (var book = new XSSFWorkbook()) {
            var sheet = book.createSheet("O'Brien Q1");
            var charts = new WorkbookCharts();
            for (int i = 0; i < 3; i++) {
                var row = sheet.createRow(i);
                var category = row.createCell(0);
                category.setCellValue("R" + i);
                charts.register(box("c" + i), category);
                var amount = row.createCell(1);
                amount.setCellValue(10 + i);
                charts.register(box("v" + i), amount);
            }
            charts.register(box("v1"), sheet.getRow(2).createCell(2));
            var cat = List.of(source("c0"), source("c1"), source("c2"));
            var values = List.of(source("v2"), source("v0"), source("v2"));
            var holes = List.of(source("missing"), source("v1"), source("absent"));
            var series =
                    List.of(
                            new PlotSeries(
                                    "Amount", "bar", "#2563eb", "left", List.of("12", "10", "12")),
                            new PlotSeries(
                                    "Plan",
                                    "line",
                                    "#abcdef",
                                    "right",
                                    Arrays.asList(null, "11", "0")));
            var figure =
                    new GridArtwork.Figure(
                            List.of(cat, values, holes),
                            1,
                            2,
                            1,
                            "Quarter",
                            List.of("R0", "R1", "R2"),
                            series,
                            "none",
                            null,
                            null,
                            false,
                            List.of(),
                            "");
            var anchor = new Box("figure", List.of(), List.of(), 1, 1, 1, null, null, null, figure);
            var page =
                    new Page(
                            1,
                            1,
                            1,
                            List.of(20d, 20d, 20d),
                            List.of(new Line(0, 0, 10, List.of(anchor))),
                            List.of(),
                            List.of(),
                            null,
                            null,
                            null,
                            "end",
                            null);
            charts.collect(sheet, page);
            book.setPrintArea(0, 0, 2, 0, 2);
            charts.write(book);
            book.write(bytes);
        }
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(bytes.toByteArray()))) {
            var sheet = book.getSheetAt(0);
            var chart = sheet.getDrawingPatriarch().getCharts().getFirst();
            assertFalse(chart.isPlotOnlyVisibleCells());
            assertEquals("t", chart.getCTChart().getLegend().getLegendPos().getVal().toString());
            assertEquals(
                    "Noto Sans SC",
                    chart.getCTChartSpace()
                            .getTxPr()
                            .getPArray(0)
                            .getPPr()
                            .getDefRPr()
                            .getEa()
                            .getTypeface());
            assertTrue(book.getAllPictures().isEmpty());
            assertTrue(book.getPrintArea(0).endsWith("$A$1:$C$3"));
            assertTrue(sheet.isColumnHidden(3) && sheet.isColumnHidden(4));
            assertFalse(sheet.isColumnHidden(2));
            assertEquals(5, sheet.getRow(0).getLastCellNum());
            assertEquals("'O''Brien Q1'!$B$3", sheet.getRow(0).getCell(3).getCellFormula());
            assertEquals(10, sheet.getRow(1).getCell(3).getNumericCellValue());
            assertEquals(CellType.BLANK, sheet.getRow(0).getCell(4).getCellType());
            assertEquals(CellType.NUMERIC, sheet.getRow(1).getCell(4).getCellType());
            assertEquals(11, sheet.getRow(1).getCell(4).getNumericCellValue());
            assertEquals(0, sheet.getRow(2).getCell(4).getNumericCellValue());
            sheet.getRow(2).getCell(1).setCellValue(-35);
            var evaluator = book.getCreationHelper().createFormulaEvaluator();
            for (int i : new int[] {0, 2})
                assertEquals(-35, evaluator.evaluate(sheet.getRow(i).getCell(3)).getNumberValue());
        }
    }
}

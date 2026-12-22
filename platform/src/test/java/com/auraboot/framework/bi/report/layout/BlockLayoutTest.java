package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.bi.controller.ReportPaperController;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.dataset.BlockFacts;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;

import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.*;

import java.io.*;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;

class BlockLayoutTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private ObjectNode doc;
    private BlockFacts facts;

    @BeforeEach
    void load() throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/operations.block.json")) {
            doc = (ObjectNode) mapper.readTree(in);
        }
        facts = new BlockFacts(ReportCompiler.compile(doc), Map.of());
        try (var in = getClass().getResourceAsStream("/report/v2.1/monthlySellerBudget.csv")) {
            new BufferedReader(new InputStreamReader(in, java.nio.charset.StandardCharsets.UTF_8))
                    .lines()
                    .skip(1)
                    .forEach(
                            line -> {
                                var a = line.split(",");
                                var row = new LinkedHashMap<String, Object>();
                                int i = 0;
                                for (var f : doc.at("/datasets/0/fields")) {
                                    String value = a[i++];
                                    row.put(
                                            f.path("id").asText(),
                                            switch (f.path("type").asText()) {
                                                case "date" -> LocalDate.parse(value);
                                                case "decimal", "integer" -> new BigDecimal(value);
                                                default -> value;
                                            });
                                }
                                facts.add("sales", row);
                            });
        }
    }

    @Test
    void draftPreviewUsesBlockFactsWithoutEnteringGridCalculation() throws Exception {
        var engine = mock(DatasetEngine.class);
        var trial = new DatasetEngine.Trial("draft", doc, Map.of(), null, null);
        var data = spy(facts);
        doReturn(
                        new DatasetEngine.Preview(
                                "revision",
                                0,
                                List.of(),
                                Map.of(),
                                List.of(),
                                null,
                                List.of(),
                                List.of()))
                .when(data)
                .preview();
        when(engine.blocks(trial)).thenReturn(data);
        var controller = new ReportPaperController(engine, mapper, null);
        var result =
                controller.preview(new ReportPaperController.Request(trial, null, null)).getData();
        assertFalse(result.pages().isEmpty());
        assertEquals(
                BlockLayout.render(doc, facts, result.digest()).pages().size(),
                result.pages().size());
        verify(engine).blocks(trial);
        verify(engine, never()).calculate(any());
    }

    @Test
    void normalizedDecimalsStayReadableInUnformattedCells() {
        var metrics = new PrintMetrics(doc);
        var spec = mapper.createObjectNode();
        spec.putObject("content").put("kind", "number");
        for (String value : List.of("100", "42000", "128000", "0.0000001", "-200")) {
            var cell = new com.auraboot.framework.bi.report.dataset.ReportInstances.Cell(
                    "amount", List.of(), List.of(), new BigDecimal(value).stripTrailingZeros().toString());
            var placed = new GridTracks.Positioned(spec, cell, 0, 1, 1);
            var ink = metrics.ink(placed, 80, 1, false, false);
            assertTrue(ink.numeric());
            assertEquals(value, ink.text());
        }
    }

    @Test
    void invalidDraftCodeDoesNotReadData() {
        var engine = mock(DatasetEngine.class);
        var trial = new DatasetEngine.Trial("bad code", doc, Map.of(), null, null);
        var controller = new ReportPaperController(engine, mapper, null);
        assertThrows(
                BusinessException.class,
                () -> controller.preview(new ReportPaperController.Request(trial, null, null)));
        verifyNoInteractions(engine);
    }

    @Test
    void aggregateBeforeDivision() {
        var total = facts.groups("sales", List.of()).get(List.of());
        assertEquals("3512", total.get("actual").toPlainString());
        assertEquals(
                0,
                total.get("actual")
                        .divide(total.get("budget"), 6, java.math.RoundingMode.HALF_UP)
                        .compareTo(total.get("rate").setScale(6, java.math.RoundingMode.HALF_UP)));
        assertEquals(7, facts.groups("sales", List.of("regionId")).size());
    }

    @Test
    void sealedPlanRoundTripAndPhysicalOutputs() throws Exception {
        var plan = BlockLayout.render(doc, facts, "sealed");
        var copy = mapper.readValue(mapper.writeValueAsBytes(plan), PaperLayout.Plan.class);
        assertTrue(copy.pages().size() > 2);
        assertTrue(copy.pages().stream().allMatch(p -> p.overlay() != null));
        assertEquals(
                2,
                copy.pages().stream()
                        .flatMap(p -> p.lines().stream())
                        .filter(l -> l.png() != null)
                        .count());
        try (var pdf = PDDocument.load(GridPdf.render(copy));
                var book = new XSSFWorkbook(new ByteArrayInputStream(GridWorkbook.render(copy)))) {
            assertEquals(copy.pages().size(), pdf.getNumberOfPages());
            assertEquals(pdf.getNumberOfPages(), book.getNumberOfSheets());
            var text = new PDFTextStripper().getText(pdf);
            assertTrue(text.contains("3,512"), text);
            assertTrue(text.contains("SALES-BUDGET"));
            assertTrue(book.getAllPictures().size() >= 3);
            var format = new org.apache.poi.ss.usermodel.DataFormatter(Locale.ROOT);
            int percentages = 0;
            for (int page = 0; page < copy.pages().size(); page++) {
                var lines = copy.pages().get(page).lines();
                for (int i = 0; i < lines.size(); i++)
                    for (var box : lines.get(i).boxes()) {
                        if (!box.ink().format().endsWith("%") || box.raw() == null) continue;
                        var cell = book.getSheetAt(page).getRow(i).getCell(box.x());
                        assertEquals(
                                org.apache.poi.ss.usermodel.CellType.NUMERIC, cell.getCellType());
                        assertEquals(box.ink().text(), format.formatCellValue(cell));
                        percentages++;
                    }
            }
            assertTrue(percentages > 20);
        }
    }

    @Test
    void sectorsSurviveSealingAndUseTheSamePixelsInExcel() throws Exception {
        var block = (ObjectNode) facts.blocks().get(2);
        block.put("shape", "donut");
        block.putArray("series")
                .addObject()
                .put("measure", "actual")
                .put("mark", "bar")
                .put("axis", "left")
                .put("color", "#2964EA");
        for (boolean visible : List.of(true, false)) {
            block.put("legend", visible);
            var plan =
                    mapper.readValue(
                            mapper.writeValueAsBytes(BlockLayout.render(doc, facts, "sealed")),
                            PaperLayout.Plan.class);
            var line =
                    plan.pages().stream()
                            .flatMap(p -> p.lines().stream())
                            .filter(l -> l.plot() != null)
                            .findFirst()
                            .orElseThrow();
            var plot = line.plot();
            assertEquals(visible, plot.legend());
            assertEquals("3512", plot.total());
            assertEquals(
                    7, plot.slices().stream().map(PaperLayout.Sector::color).distinct().count());
            assertEquals("#2964EA", plot.slices().getFirst().color());
            var bytes = Base64.getDecoder().decode(line.png());
            var image = javax.imageio.ImageIO.read(new ByteArrayInputStream(bytes));
            assertEquals(
                    visible,
                    image.getRGB(image.getWidth() / 2 + 32, 12)
                            == java.awt.Color.decode("#2964EA").getRGB());
            try (var book = new XSSFWorkbook(new ByteArrayInputStream(GridWorkbook.render(plan)))) {
                assertTrue(
                        book.getAllPictures().stream()
                                .anyMatch(p -> Arrays.equals(bytes, p.getData())));
                for (var sheet : book) {
                    assertEquals(1, sheet.getPrintSetup().getFitWidth());
                    assertEquals(1, sheet.getPrintSetup().getFitHeight());
                    assertNotNull(book.getPrintArea(book.getSheetIndex(sheet)));
                }
            }
        }
    }

    @Test
    void computedRatiosMayUseExcelPrecisionButSourceIdentifiersNeverDo() {
        var ratio = new BigDecimal("0.55746031746031746031746031746031746032");
        assertNull(GridWorkbook.excelNumber(ratio, null));
        assertNull(GridWorkbook.excelNumber(new BigDecimal("1234567890123456"), null));
        assertEquals(0.557460317460317, GridWorkbook.excelNumber(ratio, "0.557"));
        assertEquals(
                0.124, GridWorkbook.excelNumber(new BigDecimal("0.1244999999999999999"), "0.124"));
        assertEquals(12.0, GridWorkbook.excelNumber(new BigDecimal("12.000000000000000000"), null));
    }

    @Test
    void workbookDistinguishesScaleAndRoundingWithoutChangingTheValue() {
        assertEquals("0.000", GridWorkbook.numberFormat("", new BigDecimal("1.200"), "1.200"));
        assertEquals("0.00", GridWorkbook.numberFormat("0.00", new BigDecimal("2.345"), "2.35"));
        assertEquals(
                "[=2.345]\"2.34\";0.00",
                GridWorkbook.numberFormat("0.00", new BigDecimal("2.345"), "2.34"));
        assertEquals(
                "[=-0.0125]\"-1.2%\";0.0%",
                GridWorkbook.numberFormat("0.0%", new BigDecimal("-0.0125"), "-1.2%"));
    }

    @Test
    void sealedScalesIncludeZeroAndUseIndependentRightTicks() {
        var block = mapper.createObjectNode().put("shape", "cartesian").put("legend", true);
        var left =
                new PaperLayout.PlotSeries("Total", "bar", "#003366", "left", List.of("-2", "6"));
        var right =
                new PaperLayout.PlotSeries(
                        "Rate", "line", "#006633", "right", List.of("0.1", "0.2"));
        var plot = BlockGraphics.plot(block, List.of("Small", "Large"), List.of(left, right));
        assertEquals(List.of("-2", "0", "2", "4", "6"), plot.scales().get("left").ticks());
        assertEquals(
                List.of("0", "0.05", "0.1", "0.15", "0.2"), plot.scales().get("right").ticks());
    }

    @Test
    void percentagesRoundWithoutBinaryFloatingPoint() {
        var block = mapper.createObjectNode().put("shape", "pie").put("legend", true);
        var s = new PaperLayout.PlotSeries("Total", "bar", "#003366", "left", List.of("1", "1999"));
        var plot = BlockGraphics.plot(block, List.of("Small", "Large"), List.of(s));
        assertEquals("0.1%", plot.slices().getFirst().share());
        assertEquals("100.0%", plot.slices().getLast().share());
    }

    @Test
    void rejectPartialOversizeCharts() {
        ((ObjectNode) doc.withObject("/page")).put("maxDataRows", 2);
        ((ObjectNode) facts.blocks().get(2)).put("heightMm", 5000);
        assertThrows(BusinessException.class, () -> BlockLayout.render(doc, facts, "x"));
    }

    @Test
    void emptySourceStillHasTitles() {
        var plan =
                BlockLayout.render(
                        doc, new BlockFacts(ReportCompiler.compile(doc), Map.of()), "empty");
        assertTrue(
                plan.pages().stream()
                        .flatMap(p -> p.lines().stream())
                        .flatMap(l -> l.boxes().stream())
                        .anyMatch(b -> "暂无数据".equals(b.raw())));
    }

    @Test
    void countsOnlySelectedDetailsAndKeepsTheRevisionImmutable() {
        var page = (ObjectNode) doc.get("page");
        page.put("subtotalSource", "facts:actual");
        var plan = BlockLayout.render(doc, facts, "snapshot");
        var running = BigDecimal.ZERO;
        for (var p : plan.pages()) {
            assertEquals(0, running.compareTo(new BigDecimal(p.brought())));
            running = running.add(new BigDecimal(p.subtotal()));
            assertEquals(0, running.compareTo(new BigDecimal(p.cumulative())));
        }
        assertEquals(3512, running.intValueExact());
        var override = BlockLayout.render(doc, facts, "override",
                new PaperLayout.Options(1, 0, 0, "facts:orders"));
        assertEquals(5790, new BigDecimal(override.pages().getLast().cumulative()).intValueExact());
        var disabled = BlockLayout.render(doc, facts, "off",
                new PaperLayout.Options(1, 0, 0, ""));
        assertNull(disabled.pages().getFirst().subtotal());
        assertEquals("facts:actual", page.path("subtotalSource").asText());
        page.put("subtotalSource", "facts:regionId");
        assertThrows(BusinessException.class, () -> BlockLayout.render(doc, facts, "bad"));
        assertEquals(3512, new BigDecimal(plan.pages().getLast().cumulative()).intValueExact());
    }

    @Test
    void rechecksRequiredChartsAgainstThePhysicalPlan() {
        ((ObjectNode) doc.get("page")).put("requireCharts", true);
        var actual = BlockLayout.render(doc, facts, "page");
        assertEquals("image", actual.outputCharts().getFirst().mode());
        assertTrue(OutputPolicy.satisfies(doc, actual.outputCharts()));
        var empty = new PaperLayout.Plan(210, 297, 0, 0, 0, 0, 0, 0, 1, 0,
                "no-matching-rows", List.of(), null, null).withOutput(doc);
        assertEquals("missing", empty.outputCharts().getFirst().reason());
        assertFalse(OutputPolicy.satisfies(doc, empty.outputCharts()));
    }

    @Test
    void sealedJsonOnlyExposesPrintedCells() throws Exception {
        var plan = BlockLayout.render(doc, facts, "sealed");
        var result = GridText.project(plan, "mark");
        assertEquals("mark", result.watermark());
        assertEquals(plan.pages().size(), result.pages().size());
        assertTrue(result.pages().stream().anyMatch(p -> !p.rows().isEmpty()));
        var text = mapper.writeValueAsString(result);
        assertFalse(text.contains("\"raw\""));
        assertFalse(text.contains("\"digest\""));
    }
}

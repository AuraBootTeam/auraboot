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
        }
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
}

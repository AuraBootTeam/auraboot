package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.*;

class PaperLayoutTest {
    private final JsonNode doc;
    private final List<Cell> cells = new ArrayList<>();
    private final PaperLayout.Options amount = new PaperLayout.Options(1, 0, 0, "balance");

    PaperLayoutTest() throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/reconciliation.cellgrid.json")) {
            doc = new ObjectMapper().readTree(in);
        }
        for (var t : doc.at("/layout/cells")) {
            if ("text".equals(t.at("/content/kind").asText())
                    && !t.path("row").asText().endsWith("Total"))
                add(t.path("id").asText(), List.of(), t.at("/content/text").asText());
        }
        for (int i : List.of(7, 10, 9, 10, 11)) {
            var date = LocalDate.of(2026, i, 1);
            cells.add(
                    new Cell(
                            cells.stream().filter(c -> c.id().equals("quarter")).count() < 2
                                    ? "quarter"
                                    : "month",
                            List.of(),
                            List.of(date),
                            date.toString()));
        }
        for (String region : List.of("R1", "R2")) {
            add("areaKey", List.of(region), region);
            add("subtotal", List.of(region), "区域小计");
        }
        for (int i = 1; i <= 4; i++) {
            String seller = "S0" + i;
            String region = i == 4 ? "R2" : "R1";
            List<Object> key = List.of(region, seller);
            add("agentKey", key, seller);
            add("balance", key, List.of("75", "40", "198", "15").get(i - 1));
            add("personTotal", key, "人员对账");
            add("orderDetail", key, i == 1 ? "O1 · 125\nO2 · 200\n订单 Σ 325" : "订单");
            for (int j = 0; j < new int[] {2, 1, 0, 1}[i - 1]; j++)
                add("paymentKey", List.of(region, seller, j), "P" + j);
        }
    }

    @Test
    void variantsUsePhysicalPageAndCanSuppressDefault() {
        var variants = ((ObjectNode) doc.path("bands")).putObject("header").putObject("variants");
        for (var name : List.of("first", "last", "odd", "even")) {
            variants.putArray(name)
                    .addObject()
                    .put("kind", "text")
                    .put("text", name)
                    .put("align", "left");
        }
        int n = 1;
        for (var name : List.of("first", "even", "odd", "last")) {
            assertEquals(name, PaperLayout.labels(doc, "", "header", n++, 4).getFirst().text());
        }
        variants.putArray("first");
        assertTrue(PaperLayout.labels(doc, "", "header", 1, 1).isEmpty());
    }

    @Test
    void conditionUsesRawDecimalBeforeFormatting() {
        var rule = new ObjectMapper().createObjectNode().put("threshold", 40).put("op", "gt");
        assertFalse(PaperLayout.shouldBreak(rule, "40.00"));
        assertFalse(PaperLayout.shouldBreak(rule, "S02"));
        assertTrue(PaperLayout.shouldBreak(rule, "40.000000000000001"));
        for (var c : doc.at("/layout/cells"))
            if (c.path("id").asText().equals("balance"))
                ((ObjectNode) c).set("breakWhen", rule.put("op", "eq").put("threshold", 75));
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        assertEquals("manual", plan.pages().getFirst().reason());
        assertEquals("75", plan.pages().getFirst().subtotal());
    }

    @Test
    void batchBookmarksFollowPhysicalOrderAcrossCopies() throws Exception {
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        try (var pdf =
                org.apache.pdfbox.pdmodel.PDDocument.load(
                        GridPdf.renderBatch(List.of(plan, plan)))) {
            assertEquals(4, pdf.getNumberOfPages());
            var last = pdf.getDocumentCatalog().getDocumentOutline().getLastChild();
            assertEquals("4 / 4", last.getTitle());
            assertEquals(pdf.getPage(3), last.findDestinationPage(pdf));
        }
    }

    private void add(String id, List<Object> key, String text) {
        cells.add(new Cell(id, key, List.of(), text));
    }

    @Test
    void repositionsColumnsAndPreservesContribution() {
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        assertEquals(273.0 / 282, plan.scale(), 0.00001);
        assertEquals(2, plan.pages().size());
        var page = plan.pages().getFirst();
        assertEquals(15, page.widths().size());
        assertEquals(13, page.lines().size());
        assertEquals(7, plan.pages().getLast().lines().size());
        var title = page.lines().getFirst().boxes();
        assertEquals(3, title.getFirst().colspan());
        assertEquals(4, title.getLast().x());
        assertEquals(2, title.getLast().colspan());
        assertEquals(14, page.lines().get(6).boxes().getLast().x());
        assertEquals("75", page.lines().get(6).boxes().getLast().raw());
        assertEquals("313", page.subtotal());
        assertEquals("313", plan.pages().getLast().brought());
        assertEquals("15", plan.pages().getLast().subtotal());
        assertEquals("328", plan.pages().getLast().cumulative());
    }

    @Test
    void capsHorizontalSlicesWithoutSplittingHeader() {
        var plan =
                PaperLayout.render(
                        doc, cells, "hash", new PaperLayout.Options(1, 120, 3, "balance"));
        assertEquals(8, plan.pages().size());
        int running = 0;
        for (var page : plan.pages()) {
            int displayed = page.lines().stream().flatMap(row -> row.boxes().stream())
                    .filter(box -> "balance".equals(box.id()))
                    .mapToInt(box -> Integer.parseInt(box.raw())).sum();
            assertEquals(String.valueOf(running), page.brought());
            assertEquals(String.valueOf(displayed), page.subtotal());
            running += displayed;
            assertEquals(String.valueOf(running), page.cumulative());
        }
        assertEquals("328", plan.pages().getLast().cumulative());
        for (var p : plan.pages()) {
            assertTrue(p.widths().stream().mapToDouble(x -> x).sum() <= 120);
            assertEquals("title", p.lines().getFirst().boxes().getFirst().id());
        }
        assertThrows(
                BusinessException.class,
                () ->
                        PaperLayout.render(
                                doc, cells, "", new PaperLayout.Options(1, 90, 3, "balance")));
        assertThrows(
                BusinessException.class,
                () -> PaperLayout.render(doc, cells, "", new PaperLayout.Options(2, 120, 3, null)));
    }

    @Test
    void standaloneGrandTotalStaysWithTheLastMemberUnlessDisabled() throws Exception {
        var plain =
                new ObjectMapper()
                        .readTree(
                                """
{
  "policy":{"timeZone":"Asia/Shanghai","locale":"zh-CN"},
  "page":{"paper":{"kind":"standard","size":"A4"},"fit":"width","maxDataRows":2,"keepTotal":true},
  "layout":{"kind":"cellGrid","rows":[{"id":"items","heightMm":10},{"id":"summary","heightMm":10}],
    "columns":[{"id":"amount","widthMm":60}],
    "cells":[
      {"id":"key","row":"items","column":"amount","content":{"kind":"dimension","expand":"down"}},
      {"id":"sum","row":"summary","column":"amount","content":{"kind":"measure","measure":"total"}}
    ]}}
""");
        var values =
                List.of(
                        new Cell("key", List.of("A"), List.of(), "A"),
                        new Cell("key", List.of("B"), List.of(), "B"),
                        new Cell("sum", List.of(), List.of(), "30"));
        var plan = PaperLayout.render(plain, values, "", new PaperLayout.Options(1, 0, 0, null));
        assertEquals(2, plan.pages().getLast().lines().size());
        ((ObjectNode) plain.path("page")).put("keepTotal", false);
        assertEquals(
                1,
                PaperLayout.render(plain, values, "", new PaperLayout.Options(1, 0, 0, null))
                        .pages()
                        .getLast()
                        .lines()
                        .size());
        var detail = (ObjectNode) plain.at("/layout/rows/0");
        detail.put("keepWithNext", true);
        var options = new PaperLayout.Options(1, 0, 0, null);
        var kept = PaperLayout.render(plain, values, "", options);
        assertEquals(2, kept.pages().size());
        assertEquals(1, kept.pages().getFirst().lines().size());
        assertEquals(2, kept.pages().getLast().lines().size());
        detail.put("breakAfter", true);
        assertThrows(BusinessException.class, () -> PaperLayout.render(plain, values, "", options));
        detail.remove("breakAfter");
        ((ObjectNode) plain.path("page")).put("maxDataRows", 1);
        assertThrows(BusinessException.class, () -> PaperLayout.render(plain, values, "", options));
        ((ObjectNode) plain.at("/layout/cells/1/content")).put("kind", "text");
        assertFalse(new GridTracks(plain.path("layout"), values).rows.getLast().total());
    }

    @Test
    void rejectsOverflowAndKeepsTotalsWithLastDetail() {
        ((ObjectNode) doc.at("/page")).put("maxDataRows", 1);
        assertThrows(BusinessException.class, () -> PaperLayout.render(doc, cells, "", amount));
        ((ObjectNode) doc.at("/page")).put("maxDataRows", 11);
        assertEquals(2, PaperLayout.render(doc, cells, "", amount).pages().size());
        ((ObjectNode) doc.at("/layout/rows/2")).put("heightMm", 450);
        assertThrows(BusinessException.class, () -> PaperLayout.render(doc, cells, "", amount));
    }

    @Test
    void namesNormalStyleAndPreservesPrintGeometry() throws Exception {
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        var bytes = GridWorkbook.render(plan);
        try (var book = new org.apache.poi.xssf.usermodel.XSSFWorkbook(
                new java.io.ByteArrayInputStream(bytes))) {
            var xml = book.getStylesSource().getCTStylesheet().getDomNode();
            var path = javax.xml.xpath.XPathFactory.newInstance().newXPath();
            String normal = "*[local-name()='cellStyles']/*[local-name()='cellStyle']";
            assertEquals("1", path.evaluate("count(" + normal + ")", xml));
            assertEquals("Normal", path.evaluate(normal + "/@name", xml));
            assertEquals("0", path.evaluate(normal + "/@builtinId", xml));
            assertEquals("0", path.evaluate(normal + "/@xfId", xml));
            for (var sheet : book) {
                var setup = sheet.getPrintSetup();
                assertTrue(sheet.getFitToPage());
                assertEquals(1, setup.getFitHeight());
                assertEquals(1, setup.getFitWidth());
                assertEquals(plan.width() > plan.height(), setup.getLandscape());
                assertEquals(plan.left(), 25.4 * sheet.getMargin(
                        org.apache.poi.ss.usermodel.PageMargin.LEFT), 0.001);
            }
        }
    }

    @Test
    void roundTripMeasuredPagesThroughBothRenderers() throws Exception {
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        try (var pdf = org.apache.pdfbox.pdmodel.PDDocument.load(GridPdf.render(plan))) {
            assertEquals(2, pdf.getNumberOfPages());
            var outline = pdf.getDocumentCatalog().getDocumentOutline();
            assertEquals("1 / 2", outline.getFirstChild().getTitle());
            assertEquals(pdf.getPage(1), outline.getLastChild().findDestinationPage(pdf));
            var reader = new org.apache.pdfbox.text.PDFTextStripper();
            reader.setEndPage(1);
            assertTrue(reader.getText(pdf).contains("313"));
            reader.setStartPage(2);
            reader.setEndPage(2);
            assertTrue(reader.getText(pdf).contains("328"));
        }
        try (var book =
                new org.apache.poi.xssf.usermodel.XSSFWorkbook(
                        new java.io.ByteArrayInputStream(GridWorkbook.render(plan)))) {
            assertEquals(2, book.getNumberOfSheets());
            var first = book.getSheetAt(0);
            assertEquals(75d, first.getRow(6).getCell(14).getNumericCellValue());
            assertTrue(
                    first.getMergedRegions().stream()
                            .anyMatch(r -> "E1:F1".equals(r.formatAsString())));
        }
    }

    @Test
    void rejectsBrokenBackgroundBeforeRendering() {
        ((ObjectNode) doc.path("layout")).putObject("imprint").put("png", "bad-png");
        assertThrows(BusinessException.class, () -> PaperLayout.render(doc, cells, "hash", amount));
    }

    @Test
    void imprintUsesFinalCoordinatesAndRejectsOverlapAndMissingInstances() {
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        var page = plan.pages().getFirst();
        var ids =
                page.lines().stream()
                        .flatMap(line -> line.boxes().stream())
                        .map(PaperLayout.Box::id)
                        .toList();
        var unique =
                ids.stream().filter(id -> Collections.frequency(ids, id) == 1).limit(2).toList();
        assertEquals(2, unique.size());
        var form = ((ObjectNode) doc.path("layout")).putObject("imprint").put("dx", 12);
        var fields = form.putArray("fields");
        for (int i = 0; i < 2; i++)
            fields.addObject()
                    .put("cell", unique.get(i))
                    .put("x", 500 * i)
                    .put("y", 100)
                    .put("width", 500)
                    .put("height", 500);
        var sheet = List.of(page);
        assertEquals(51.2, Imprint.resolve(doc, 210, 297, sheet).fields().get(1).x());
        ((ObjectNode) fields.get(1)).put("x", 499);
        assertThrows(BusinessException.class, () -> Imprint.resolve(doc, 210, 297, sheet));
        ((ObjectNode) fields.get(1)).put("x", 500);
        form.put("dx", -1);
        assertThrows(BusinessException.class, () -> Imprint.resolve(doc, 210, 297, sheet));
        form.put("dx", 12);
        assertThrows(
                BusinessException.class, () -> Imprint.resolve(doc, 210, 297, List.of(page, page)));
        ((ObjectNode) fields.get(1)).put("cell", "missing");
        assertThrows(BusinessException.class, () -> Imprint.resolve(doc, 210, 297, sheet));
    }

    @Test
    void preservesSheetNamesAndNumbersContinuationPages() {
        var reserved = new TreeSet<String>(String.CASE_INSENSITIVE_ORDER);
        reserved.addAll(List.of("Orders", "Orders (3)"));
        assertEquals("Orders", BookLayout.pageName("Orders", 1, reserved));
        assertEquals("Orders (2)", BookLayout.pageName("Orders", 2, reserved));
        assertEquals("Orders (4)", BookLayout.pageName("Orders", 3, reserved));
        assertEquals(
                "A".repeat(26) + " (2)",
                BookLayout.pageName("A".repeat(26) + "📄XYZ", 2, reserved));
    }

    @Test
    void oversizedNestedPaymentsKeepEveryReceiptAndTotal() throws Exception {
        ((ObjectNode) doc.path("page")).put("maxDataRows", 6);
        for (int j = 2; j < 39; j++)
            add("paymentKey", List.of("R1", "S01", j), "P" + j);
        var plan = PaperLayout.render(doc, cells, "hash", amount);
        assertEquals(9, plan.pages().size());
        var payments = new ArrayList<Integer>();
        var amounts = new ArrayList<String>();
        for (var page : plan.pages()) {
            var ids = new ArrayList<String>();
            for (var line : page.lines()) {
                for (var box : line.boxes()) {
                    ids.add(box.id());
                    if (box.id().equals("paymentKey") && box.row().contains("S01"))
                        payments.add((Integer) box.row().getLast());
                    if (box.id().equals("balance")) amounts.add(box.raw());
                }
            }
            assertEquals("title", ids.getFirst());
            if (page.number() == 7) {
                assertTrue(ids.containsAll(List.of("orderDetail", "personTotal", "balance")));
                assertEquals(5, Collections.frequency(ids, "paymentKey"));
            }
        }
        assertEquals(java.util.stream.IntStream.range(0, 39).boxed().toList(), payments);
        assertEquals(List.of("75", "40", "198", "15"), amounts);
    }

    @Test
    void nestedContinuationDoesNotRepeatSiblingAmounts() throws Exception {
        var mapper = new ObjectMapper();
        var page = mapper.readTree("""
        {"policy":{"timeZone":"UTC","locale":"en-US"},
         "page":{"paper":{"kind":"standard","size":"A4"},"fit":"width","maxDataRows":1},
         "layout":{"kind":"cellGrid","rows":[{"id":"r","heightMm":10}],
         "columns":[{"id":"left","widthMm":60},{"id":"right","widthMm":60}],
         "cells":[{"id":"order","row":"r","column":"left","content":{"kind":"dimension","expand":"down"}}]}}
        """);
        var inner = PaperLayout.render(page,List.of(
                new Cell("order",List.of("A"),List.of(),"first"),
                new Cell("order",List.of("B"),List.of(),"second")), "child", null);
        assertEquals(2,inner.pages().size());
        ((ObjectNode)page.at("/layout/cells/0/content")).removeAll().put("kind","subreport");
        ((ObjectNode)page.path("layout")).withArray("cells").addObject()
                .put("id","payment").put("row","r").put("column","right")
                .putObject("content").put("kind","measure").put("measure","total");
        var values = List.of(new Cell("order",List.of(),List.of(),"first\nsecond",inner),
                new Cell("payment", List.of(),List.of(),"12"));
        var p = PaperLayout.render(page,values,"parent",new PaperLayout.Options(1,0,0,"payment"));
        assertEquals(2,p.pages().size());
        assertEquals("first",p.pages().getFirst().lines().getFirst().boxes().getFirst().raw());
        var last = p.pages().getLast();
        assertEquals(1,last.lines().getFirst().boxes().size());
        assertEquals("second",last.lines().getFirst().boxes().getFirst().raw());
        assertEquals(12,Double.parseDouble(last.cumulative()),.001);
        assertEquals(0,Double.parseDouble(last.subtotal()),.001);
        ((ObjectNode)page.path("layout")).put("repeatHeaderRows",1);
        assertThrows(BusinessException.class,()->PaperLayout.render(page,values,"parent",null));
    }
}

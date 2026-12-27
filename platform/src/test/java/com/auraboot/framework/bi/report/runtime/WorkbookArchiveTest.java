package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;

class WorkbookArchiveTest {
    @Test
    void verifyDesignerGroupKeysAgainstOriginalRows() throws Exception {
        var json = new ObjectMapper();
        try (var input = getClass().getResourceAsStream("/report/v2.1/analysis-contract.json")) {
            var sample = json.readTree(input).path("sheet");
            var fields = new java.util.HashMap<String, com.fasterxml.jackson.databind.JsonNode>();
            var ids = java.util.List.of("region", "day", "amount");
            var sheet = json.createObjectNode();
            sheet.set("merges", sample.path("merges"));
            var checks = sheet.putArray("checks");
            int r = 0;
            for (var row : sample.path("rows")) {
                r++;
                for (int c = 0; c < row.size(); c++) {
                    String value = row.get(c).asText();
                    if (value.isEmpty()) continue;
                    String address = String.valueOf((char)('A' + c)) + r;
                    var cell = checks.addObject().put("id", address).put("ref", address);
                    if (r == 1) {
                        fields.put(ids.get(c), json.createObjectNode().put("id", ids.get(c))
                                .put("label", value).put("type", c == 2 ? "decimal" : "string"));
                    }
                    if (r > 1 && c == 2) {
                        cell.put("original", value).put("field", "amount")
                                .set("groupMatch", sample.path("groups").get(r - 2));
                    } else cell.putObject("content").put("text", value);
                }
            }
            WorkbookGroups.check(sheet, fields);
            sheet.remove("merges");
            assertThrows(RunProtocol.Problem.class, () -> WorkbookGroups.check(sheet, fields));
        }
    }


    @Test
    void normalizeSharedCaptions() throws Exception {
        try (var input = getClass().getResourceAsStream("/report/v2.1/analysis-contract.json")) {
            for (var pair : new ObjectMapper().readTree(input).path("captions")) {
                assertEquals(pair.get(1).asText(), WorkbookGroups.normalize(pair.get(0).asText()));
            }
        }
    }

    @Test
    void verifyChartLabelsExactlyAndFailClosedOnFormulaErrors() throws Exception {
        for (String formula : java.util.List.of("A1", "1/0")) {
            var bytes = new ByteArrayOutputStream();
            try (var book = new XSSFWorkbook()) {
                var row = book.createSheet("Labels").createRow(0);
                row.createCell(0).setCellValue("001");
                row.createCell(1).setCellFormula(formula);
                book.write(bytes);
            }
            var proof =
                    new ObjectMapper()
                            .readTree(
                                    """
                    {"sheets":[{"name":"Labels","widths":[18.52,18.52],"heights":[5.29],
                     "checks":[{"ref":"A1","id":"a","content":{"kind":"text","text":"001"}},
                     {"ref":"B1","id":"b","formula":"%s","content":{"kind":"formula"}}]}]}
                    """.formatted(formula));
            if (formula.equals("1/0")) {
                assertThrows(
                        RunProtocol.Problem.class,
                        () -> WorkbookArchive.validate(bytes.toByteArray(), proof));
            } else {
                var label = WorkbookArchive.validate(bytes.toByteArray(), proof).get("b");
                assertTrue(label.matches("001"));
                assertFalse(label.matches("1"));
                assertFalse(label.matches("001 "));
            }
        }
    }

    @Test
    void originalFileAndTemplateMustAgree() throws Exception {
        var bytes = new ByteArrayOutputStream();
        try (var book = new XSSFWorkbook()) {
            var row = book.createSheet("Budget").createRow(0);
            row.createCell(0).setCellValue(25);
            row.createCell(1).setCellFormula("A1+10");
            book.write(bytes);
        }
        var proof =
                new ObjectMapper()
                        .readTree(
                                """
                {"sheets":[{"name":"Budget","widths":[18.52,18.52],"heights":[5.29],
                 "checks":[{"ref":"A1","id":"a","content":{"kind":"number","value":"25"},"original":"25.00"},{"ref":"B1","id":"b","formula":"A1+10","content":{"kind":"formula"}}]}]}
                """);
        var results = WorkbookArchive.validate(bytes.toByteArray(), proof);
        assertEquals(35, results.get("b").number().intValueExact());
        var missing = proof.deepCopy();
        ((com.fasterxml.jackson.databind.node.ArrayNode) missing.at("/sheets/0/checks")).remove(0);
        assertThrows(
                RunProtocol.Problem.class,
                () -> WorkbookArchive.validate(bytes.toByteArray(), missing));
        ((ObjectNode) proof.at("/sheets/0/checks/0")).put("original", "26");
        assertThrows(
                RunProtocol.Problem.class,
                () -> WorkbookArchive.validate(bytes.toByteArray(), proof));
        assertThrows(
                RunProtocol.Problem.class, () -> WorkbookArchive.validate(new byte[10], proof));
    }

    @Test
    void verifyPageBreaksAndDrawingInventory() throws Exception {
        var live =
                new ObjectMapper()
                        .readTree(
                                """
            {"layout":{"cells":[],"rows":[{"breakAfter":true}]},"page":{
            "paper":{"size":"A4"},"orientation":"portrait","fit":"width",
            "marginMm":{"left":12.7,"right":12.7,"top":12.7,"bottom":12.7}}}
            """);
        try (var book = new XSSFWorkbook()) {
            var sheet = book.createSheet("Test");
            var margins = sheet.getCTWorksheet().getPageMargins();
            margins.setTop(0.5);
            margins.setRight(0.5);
            margins.setBottom(0.5);
            margins.setLeft(0.5);
            sheet.setRowBreak(0);
            WorkbookArchive.output(sheet, live);
            sheet.removeRowBreak(0);
            assertEquals(
                    "WORKBOOK_PAGE",
                    assertThrows(
                                    RunProtocol.Problem.class,
                                    () -> WorkbookArchive.output(sheet, live))
                            .getMessage());
            sheet.setRowBreak(0);
            var drawing = sheet.createDrawingPatriarch();
            drawing.createChart(drawing.createAnchor(0, 0, 0, 0, 1, 1, 4, 6));
            assertEquals(
                    "WORKBOOK_OUTPUT",
                    assertThrows(
                                    RunProtocol.Problem.class,
                                    () -> WorkbookArchive.output(sheet, live))
                            .getMessage());
        }
    }

    @Test
    void rejectMissingBindingsAndCrossedGroupsEvenIfTotalsHappenToMatch() throws Exception {
        var mapper = new ObjectMapper();
        var fields =
                java.util.Map.of(
                        "region",
                        mapper.readTree("{\"id\":\"region\",\"type\":\"string\"}"),
                        "value",
                        mapper.readTree("{\"id\":\"value\",\"type\":\"decimal\"}"));
        var sheet =
                mapper.readTree(
                        """
            {"checks":[{"ref":"A1","content":{"text":"Region"}},{"ref":"B1","content":{"text":"Value"}},
            {"ref":"A2","content":{"text":"East"}},{"ref":"B2","field":"value","original":"30",
            "groupMatch":[{"field":"region","value":"East"}]}]}
            """);
        WorkbookGroups.check(sheet, fields);
        var target = (ObjectNode) sheet.at("/checks/3");
        ((ObjectNode) target.at("/groupMatch/0")).put("value", "West");
        assertThrows(RunProtocol.Problem.class, () -> WorkbookGroups.check(sheet, fields));
        target.remove("groupMatch");
        assertThrows(RunProtocol.Problem.class, () -> WorkbookGroups.check(sheet, fields));
        target.remove("field");
        assertThrows(RunProtocol.Problem.class, () -> WorkbookGroups.check(sheet, fields));
    }
}

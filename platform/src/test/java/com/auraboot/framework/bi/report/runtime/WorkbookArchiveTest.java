package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;

class WorkbookArchiveTest {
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
        assertEquals(35, results.get("b").intValueExact());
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

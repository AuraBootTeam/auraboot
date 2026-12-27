package com.auraboot.framework.bi.report.runtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;

import static org.junit.jupiter.api.Assertions.*;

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
        var proof = new ObjectMapper().readTree("""
                {"sheets":[{"name":"Budget","widths":[20,20],"heights":[10],
                 "checks":[{"ref":"A1","original":"25.00"},{"ref":"B1","formula":"A1+10","content":{"kind":"formula"}}]}]}
                """);
        WorkbookArchive.validate(bytes.toByteArray(), proof);
        ((ObjectNode) proof.at("/sheets/0/checks/0")).put("original","26");
        assertThrows(RunProtocol.Problem.class, () -> WorkbookArchive.validate(bytes.toByteArray(),proof));
        assertThrows(RunProtocol.Problem.class, () -> WorkbookArchive.validate(new byte[10],proof));
    }
}

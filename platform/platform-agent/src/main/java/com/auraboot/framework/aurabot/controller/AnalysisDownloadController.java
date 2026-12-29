package com.auraboot.framework.aurabot.controller;

import com.auraboot.framework.agent.provider.RelatedSetQuery;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;

import lombok.RequiredArgsConstructor;

import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;
import java.util.Map;

@RestController
@RequiredArgsConstructor
@AuthenticatedAccess(
        "Owner only. Re-check all source model permissions and result freshness before exporting.")
public class AnalysisDownloadController {
    private final RelatedSetQuery analyses;

    @GetMapping("/api/ai/aurabot/analysis/{id}/download")
    public ResponseEntity<byte[]> downloadAnalysisWorkbook(@PathVariable String id) throws IOException {
        Map<String, Object> receipt;
        try {
            receipt = analyses.export(id);
        } catch (IllegalArgumentException denied) {
            return ResponseEntity.notFound().build();
        }
        try (var book = new XSSFWorkbook();
                var output = new ByteArrayOutputStream()) {
            var sheet = book.createSheet("分析结果");
            var header = sheet.createRow(0);
            header.createCell(0)
                    .setCellValue(String.valueOf(receipt.getOrDefault("dimension", "记录")));
            int col = 1;
            for (Object label : (List<?>) receipt.getOrDefault("columns", List.of())) {
                header.createCell(col++).setCellValue(label.toString());
            }
            int i = 1;
            for (Object item : (List<?>) receipt.get("rows")) {
                var row = sheet.createRow(i++);
                if (item instanceof Map<?, ?> group) {
                    row.createCell(0).setCellValue(group.get("group").toString());
                    int j = 1;
                    for (Object value : (List<?>) group.get("values"))
                        row.createCell(j++).setCellValue(value.toString());
                } else {
                    row.createCell(0).setCellValue(item.toString());
                }
            }
            for (int index = 0; index < col; index++) sheet.setColumnWidth(index, 32 * 256);
            sheet.createFreezePane(1, 1);
            var basis = book.createSheet("计算依据");
            int n = 0;
            for (String key : List.of("scope", "conditions", "asOf")) {
                basis.createRow(n++).createCell(0).setCellValue(String.valueOf(receipt.get(key)));
            }
            basis.setColumnWidth(0, 100 * 256);
            book.write(output);
            return ResponseEntity.ok()
                    .header("Cache-Control", "private, no-store")
                    .header("Content-Disposition", "attachment; filename=analysis.xlsx")
                    .header(
                            "Content-Type",
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
                    .body(output.toByteArray());
        }
    }
}

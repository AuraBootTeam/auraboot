package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.entity.KnowledgeBase;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeWorkbookTest {
    @Test
    void previewUsesActualSplitterAndPreservesHeaderRowsEmptyCellsAndSheetBoundary() throws Exception {
        var out = new ByteArrayOutputStream();
        try (var workbook = new XSSFWorkbook()) {
            var sheet = workbook.createSheet("Plant V3");
            var header = sheet.createRow(0);
            for (String name : List.of("Code", "Min (Nm)", "Max (Nm)", "Gauge")) {
                header.createCell(header.getPhysicalNumberOfCells()).setCellValue(name);
            }
            for (int i = 1; i <= 120; i++) {
                var row = sheet.createRow(i);
                row.createCell(0).setCellValue("ZX" + i);
                if (i != 70) row.createCell(1).setCellValue(0.6);
                row.createCell(2).setCellValue(0.9);
                if (i != 80) row.createCell(3).setCellValue("J" + i);
            }
            var second = workbook.createSheet("Other");
            second.createRow(0).createCell(0).setCellValue("Notes");
            second.createRow(3).createCell(0).setCellValue("wide\ncell".repeat(100));
            workbook.write(out);
        }
        var parser = new DocumentParserService();
        var pipeline = new KbChunkIngestPipeline(new ChunkingService(), null, null, null);
        var service = new DocumentProcessingService(null, null, parser, pipeline, null, null, null, null);
        var preview = service.preview(new ByteArrayInputStream(out.toByteArray()), "xlsx",
                KnowledgeBase.builder().chunkSize(500).chunkOverlap(50).build());
        var all = pipeline.split(parser.parse(new ByteArrayInputStream(out.toByteArray()), "xlsx"), 500, 50);
        assertThat(preview.chunks()).isEqualTo(all);
        assertThat(preview.chunkCount()).isEqualTo(all.size());
        assertThat(all.getLast().content()).startsWith("# Sheet: Other\n[Row 1]\tNotes\n[Row 4]\t")
                .contains("wide cell".repeat(100)).doesNotContain("Plant");
        var rows = all.subList(0, all.size() - 1);
        assertThat(rows).hasSizeGreaterThan(1).allSatisfy(chunk ->
                assertThat(chunk.content()).startsWith("# Sheet: Plant V3\n[Row 1]\tCode\tMin (Nm)\tMax (Nm)\tGauge\n"));
        var actual = rows.stream().flatMap(c -> c.content().lines().skip(2)).toList();
        assertThat(actual).hasSize(120);
        for (int i = 1; i <= 120; i++) {
            assertThat(actual.get(i - 1)).isEqualTo("[Row " + (i + 1) + "]\tZX" + i + "\t"
                    + (i == 70 ? "" : "0.6") + "\t0.9\t" + (i == 80 ? "" : "J" + i));
        }
    }
}

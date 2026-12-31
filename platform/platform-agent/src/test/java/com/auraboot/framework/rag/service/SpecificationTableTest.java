package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import java.io.*;
import java.util.*;
import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class SpecificationTableTest {
    private static RetrievalResult row(String model,String... cells) {
        return RetrievalResult.builder().content(SpecificationTable.encode(model,"PDF p.5",List.of(cells)))
                .documentPid("doc").docName("manual").build();
    }

    @Test void resolvesEveryRequestedPairOrDeclines() {
        var left=row("ZX-71","宽度\t16 mm","高度\t80 mm");
        var right=row("ZX-85","高度\t90 mm","宽度\t21 mm");
        var scope=new KnowledgeScope("ZX-71 和 ZX-85 的宽度和高度分别是多少？");
        assertThat(scope.sourceExcerpt(List.of(right,left))).contains("ZX-71 · PDF p.5 · 宽度 16 mm",
                "高度 80 mm","ZX-85 · PDF p.5 · 高度 90 mm","宽度 21 mm");
        assertThat(scope.sourceExcerpt(List.of(left))).startsWith("暂未找到");
        assertThat(scope.sourceExcerpt(List.of(left,row("ZX-85","高度\t90 mm")))).startsWith("暂未找到");
        assertThat(new KnowledgeScope("ZX-71 的高度和颜色是什么？").sourceExcerpt(List.of(left))).startsWith("暂未找到");
    }

    @Test void declinesConflictsAndDoesNotConflateSimilarIdentifiers() {
        var a=row("RV-41","功耗\t4 W");
        var b=row("RV-41","功耗\t6 W");
        var scope=new KnowledgeScope("RV-41 功耗是多少？");
        assertThat(scope.sourceExcerpt(List.of(a,b))).contains("不一致","manual","PDF p.5").doesNotContain("4 W");
        assertThat(scope.parameterRows(List.of(row("RV-410","功耗\t4 W")))).isEmpty();
        assertThat(new KnowledgeScope("RV-41 峰值功耗是多少？").sourceExcerpt(List.of(a))).startsWith("暂未找到");
    }

    @Test void doesNotPromoteUnscopedRowsOrConfuseTwoModels() {
        String table="项目 参数\n型号 VX-7\n宽度 3 mm\n厚度 4 mm\n高度 5 mm";
        assertThat(SpecificationTable.textTables(table)).hasSize(1);
        assertThat(SpecificationTable.textTables("已作废\n"+table)).isEmpty();
        assertThat(SpecificationTable.textTables(table+"\n型号 VX-8")).isEmpty();
        assertThat(SpecificationTable.textTables("@scope status=draft\n"+table)).isEmpty();
    }

    @Test void keepsTableIdentityOnSplit() {
        var body=SpecificationTable.encode("LX-20","PDF p.3",List.of("输出\t18 V","精度\t1 mm","长度\t19 mm"));
        var parts=new ChunkingService().chunk("intro"+SpecificationTable.APPENDIX+body,44,5,false);
        assertThat(parts.getFirst().content()).isEqualTo("intro");
        assertThat(parts.size()).isGreaterThan(2);
        assertThat(parts.subList(1,parts.size())).allMatch(c -> c.content().startsWith("# Specification: LX-20\tPDF p.3\n"));
    }

    @Test void pdfCoordinatesBindColumnsInBothOrientations() throws Exception {
        var out=new ByteArrayOutputStream();
        try (var doc=new PDDocument()) {
            addPage(doc,new String[][]{{"Parameter","SG-10","SG-20"},{"Current","2 A","3 A"},{"Mass","4 kg","5 kg"}});
            addPage(doc,new String[][]{{"Model","Width","Height"},{"RQ-4","3 mm","1 mm"},{"RQ-6","5 mm","7 mm"}});
            doc.save(out);
        }
        String parsed=new DocumentParserService().parse(new ByteArrayInputStream(out.toByteArray()),"pdf");
        var rows=new ChunkingService().chunk(parsed,400,30,false).stream()
                .map(c -> RetrievalResult.builder().content(c.content()).build()).toList();
        assertThat(new KnowledgeScope("SG-20 Current?").sourceExcerpt(rows)).contains("PDF p.1","3 A").doesNotContain("2 A");
        assertThat(new KnowledgeScope("RQ-4 Width?").sourceExcerpt(rows)).contains("PDF p.2","3 mm").doesNotContain("5 mm");
    }

    @Test void supportsCenteredLabelsButNotShiftedOrDuplicateRows() throws Exception {
        var out=new ByteArrayOutputStream();
        try (var doc=new PDDocument()) {
            addPage(doc,new String[][]{{"", "GX-53: 20 l"}, {"Capacity","GX-54: 40 l"}, {"","GX-55: 80 l"}});
            addPage(doc,new String[][]{{"Speed","MN-10: 15 rpm"}, {"","MN-11: 20 rpm"}, {"","MN-12: 25 rpm"}});
            addPage(doc,new String[][]{{"","PQ-10: 3 kg"}, {"Weight","PQ-10: 4 kg"}, {"","PQ-11: 7 kg"}});
            doc.save(out);
        }
        String text=new DocumentParserService().parse(new ByteArrayInputStream(out.toByteArray()),"pdf");
        assertThat(text).contains("# Specification: GX-54\tPDF p.1\nCapacity\t40 l")
                .doesNotContain("# Specification: MN-", "# Specification: PQ-");
    }

    private void addPage(PDDocument doc,String[][] grid) throws IOException {
        PDPage page=new PDPage();
        doc.addPage(page);
        try (var stream=new PDPageContentStream(doc,page)) {
            for (int r=0;r<grid.length;r++) for (int c=0;c<grid[r].length;c++) {
                if (grid[r][c].isEmpty()) continue;
                stream.beginText();
                stream.setFont(PDType1Font.HELVETICA,12);
                stream.newLineAtOffset(50+140*c,700-25*r);
                stream.showText(grid[r][c]);
                stream.endText();
            }
        }
    }
}

package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import org.junit.jupiter.api.Test;
import java.util.*;
import static org.assertj.core.api.Assertions.assertThat;

class AlignedTableCursorTest {
    private static List<Cell> row(int y,String... text) {
        var row=new ArrayList<Cell>();
        for(int i=0;i<text.length;i++) if (!text[i].isEmpty()) row.add(new Cell(20+i*75,y,text[i]));
        return row;
    }
    private static final List<List<Cell>> FIRST=List.of(
            row(20,"型号","工况(V)","测试条件(℃)","输出(W)","重量(kg)"),
            row(40,"RK12","12","25","7",""),row(60,"RK12","24","35","","3"));
    @Test void sparseColumnsKeepTheirPositionsOnExplicitContinuation() {
        var cursor=new AlignedTableCursor();
        List<String> blocks=new ArrayList<>();
        cursor.page(4,FIRST,blocks);
        cursor.page(5,List.of(row(10,"续表"),row(30,"RK15","24","25","9","4")),blocks);
        assertThat(blocks).hasSize(3);
        assertThat(blocks.get(1)).contains("重量\t3kg(@24V、35℃)","r2c4").doesNotContain("输出");
        assertThat(blocks.get(2)).contains("RK15\tPDF p.5","输出\t9W(@24V、25℃)","headerPage=4");
        var graph=new ConditionGraph<String>();
        graph.add("RK12","输出","7W(@12V、25℃)","low");
        graph.add("RK12","输出","9W(@24V、25℃)","high");
        assertThat(graph.select("RK12 在24V和25℃下的输出")).containsExactly("high");
        assertThat(graph.select("RK12 在24V下的输出")).hasSize(2);
    }
    @Test void skipUnqualifiedRowsAndRejectPartialMatches() {
        var cursor=new AlignedTableCursor();
        List<String> blocks=new ArrayList<>();
        cursor.page(1,FIRST,blocks);
        cursor.page(2,List.of(row(10,"续表"),row(30,"RK15","","25","9","4")),blocks);
        cursor.page(3,List.of(row(10,"续表"),row(30,"RK15","24","25","9","4")),blocks);
        cursor.page(4,List.of(FIRST.getFirst(),FIRST.get(1),FIRST.get(1)),blocks);
        assertThat(blocks).hasSize(2);
    }

    @Test void fileParserCarriesHeaderCoordinatesAcrossExplicitContinuation() throws Exception {
        try (var doc=new org.apache.pdfbox.pdmodel.PDDocument()) {
            for (var grid:List.of(
                    List.of(row(20,"Model","Condition(V)","Power(W)","Mass(kg)"),
                            row(40,"BC21","12","9",""),row(60,"BC21","24","16","6")),
                    List.of(row(20,"Continued"),row(40,"BC30","12","","7")))) {
                var page=new org.apache.pdfbox.pdmodel.PDPage();
                doc.addPage(page);
                try (var canvas=new org.apache.pdfbox.pdmodel.PDPageContentStream(doc,page)) {
                    for (var line:grid) for (var cell:line) {
                        canvas.beginText();
                        canvas.setFont(org.apache.pdfbox.pdmodel.font.PDType1Font.HELVETICA,8);
                        canvas.newLineAtOffset(cell.x(),720-cell.y());
                        canvas.showText(cell.text());
                        canvas.endText();
                    }
                }
            }
            var bytes=new java.io.ByteArrayOutputStream();
            doc.save(bytes);
            String text=new DocumentParserService().parse(new java.io.ByteArrayInputStream(bytes.toByteArray()),"pdf");
            assertThat(text).contains("BC30\tPDF p.2\nMass\t7kg(@12V)","headerPage=1 headerRow=0","Power\t16W(@24V)")
                    .doesNotContain("Power\t7W");
        }
    }
}

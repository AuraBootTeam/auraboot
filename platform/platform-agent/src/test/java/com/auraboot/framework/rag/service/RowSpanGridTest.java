package com.auraboot.framework.rag.service;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class RowSpanGridTest {
    private String parse(String secondId,String secondPoint,int divider,boolean bottom) throws Exception {
        try (var doc=new PDDocument()) {
            var page=new PDPage();
            doc.addPage(page);
            String[][] rows={{"Model","Condition","Power","","Mass"},{"","","Min","Max",""},{"","","W","W","kg"},
                    {"ZR65","5bar","11","22","9"},{secondId,secondPoint,"17","24",""}};
            try (var g=new PDPageContentStream(doc,page)) {
                for (int i=0;i<=5;i++) {
                    g.moveTo(40+80*i,i==3?680:700);
                    g.lineTo(40+80*i,600);
                    g.stroke();
                }
                for (int j=0;j<=rows.length;j++) {
                    if (j==4 && divider<0 || j==5 && !bottom) continue;
                    g.moveTo(j==4?divider:40,700-20*j);
                    g.lineTo(440,700-20*j);
                    g.stroke();
                }
                for (int r=0;r<rows.length;r++) for (int c=0;c<5;c++) {
                    if (rows[r][c].isEmpty()) continue;
                    g.beginText();
                    g.setFont(PDType1Font.HELVETICA,9);
                    g.newLineAtOffset(45+80*c,688-20*r-(c==0 && r==3 && secondId.isBlank()?10:0));
                    g.showText(rows[r][c]);
                    g.endText();
                }
            }
            var data=new ByteArrayOutputStream();
            doc.save(data);
            return new DocumentParserService().parse(new ByteArrayInputStream(data.toByteArray()),"pdf");
        }
    }

    @Test void centeredModelSpansTwoOperatingPointsWithSharedParentHeader() throws Exception {
        String parsed=parse("","8bar",120,true);
        assertThat(parsed).contains("ZR65\tPDF p.1","PowerMin\t11W(@5bar)\n@cell r3c2",
                "PowerMax\t24W(@8bar)\n@cell r4c3","modelRows=3-4 conditionColumn=1","Mass\t9kg(@5bar)")
                .doesNotContain("Mass\t9kg(@8bar)","PowerMax\t24W(@5bar)");
        assertThat(parsed.lines().filter(s->s.startsWith("@cell "))).hasSize(5);
    }

    @Test void incompleteOrAmbiguousBordersCannotImplyASharedModel() throws Exception {
        for (String result:new String[]{parse("","8bar",-1,true),parse("","8bar",120,false),
                parse("ZR66","8bar",120,true),parse("","5bar",120,true),parse("","except",120,true)})
            assertThat(result).doesNotContain("@cell ","PowerMax\t","Max\t");
    }

    @Test void fullWidthSeparatorStartsANewModel() throws Exception {
        String parsed=parse("ZR66","8bar",40,true);
        var parts=parsed.split("# Specification: ZR66");
        assertThat(parts).hasSize(2);
        assertThat(parts[0]).contains("PowerMax\t22W(@5bar)").doesNotContain("PowerMax\t24W");
        assertThat(parts[1]).contains("PowerMax\t24W(@8bar)").doesNotContain("PowerMax\t22W");
    }
}

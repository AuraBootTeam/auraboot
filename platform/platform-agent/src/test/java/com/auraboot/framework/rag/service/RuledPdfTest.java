package com.auraboot.framework.rag.service;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class RuledPdfTest {
    @Test void reconstructDrawnGridThroughFileParser() throws Exception {
        try (var doc=new PDDocument()) {
            var page=new PDPage();
            doc.addPage(page);
            String[][] rows={{"Model","Flow","","Mass"},{"","9 bar","17 bar",""},{"","L/s","L/s","kg"},
                    {"RZ41","6","","105"},{"RZ42","","14","203"}};
            try (var g=new PDPageContentStream(doc,page)) {
                for (int i=0;i<=4;i++) {
                    g.moveTo(50+90*i,i==2?680:700);
                    g.lineTo(50+90*i,600);
                    g.stroke();
                }
                for (int j=0;j<=rows.length;j++) {
                    g.moveTo(50,700-20*j);
                    g.lineTo(410,700-20*j);
                    g.stroke();
                }
                for (int r=0;r<rows.length;r++) for (int c=0;c<4;c++) {
                    if (rows[r][c].isEmpty()) continue;
                    g.beginText();
                    g.setFont(PDType1Font.HELVETICA,9);
                    g.newLineAtOffset(55+90*c,688-20*r);
                    g.showText(rows[r][c]);
                    g.endText();
                }
            }
            var data=new ByteArrayOutputStream();
            doc.save(data);
            var parsed=new DocumentParserService().parse(new ByteArrayInputStream(data.toByteArray()),"pdf");
            assertThat(parsed).contains("RZ41\tPDF p.1\nFlow\t6L/s(@9bar)\n@cell r3c1",
                    "RZ42\tPDF p.1\nFlow\t14L/s(@17bar)\n@cell r4c2","Mass\t203kg\n@cell r4c3")
                    .doesNotContain("14L/s(@9bar)","6L/s(@17bar)");
        }
    }
}

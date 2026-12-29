package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import com.auraboot.framework.rag.service.PdfRulings.Edge;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;
import org.junit.jupiter.api.Test;
import java.util.*;
import static org.assertj.core.api.Assertions.assertThat;

class NativeFactGridTest {
    private static List<Cell> row(float y,String... values) {
        List<Cell> result=new ArrayList<>();
        for (int i=0;i<values.length;i++)
            if (!values[i].isEmpty()) result.add(new Cell(5+i*60,y,values[i]));
        return result;
    }

    @Test void mergedHeadingAndSparseNumericColumnsKeepCoordinates() {
        var lines=List.of(row(10,"型号","流量","","重量"),row(20,"","10 bar","20 bar",""),
                row(30,"","L/s","L/s","kg"),row(40,"ZM51","7","","12"),row(50,"ZM52","8","9","14"));
        List<Edge> edges=List.of(new Edge(0,0,60),new Edge(60,0,60),new Edge(120,16,60),
                new Edge(180,0,60),new Edge(240,0,60));
        var values=NativeFactGrid.resolve(3,lines,edges);
        assertThat(values).extracting(NativeFactGrid.Fact::data)
                .containsExactly("流量\t7L/s(@10bar)","重量\t12kg","流量\t8L/s(@10bar)","流量\t9L/s(@20bar)","重量\t14kg");
        assertThat(values.getFirst().anchor()).contains("r3c1","x65","y40","r0c1-2");
        assertThat(NativeFactGrid.resolve(3,lines,List.of())).isEmpty();
    }

    @Test void repeatedValueColumnAndUnitLabelsNeedUnambiguousTitle() {
        var lines=new ArrayList<>(List.of(row(10,"PB91"),row(40,"总长度","[mm]","43"),
                row(60,"宽度","[mm]","23"),row(80,"极限电压","[V]","< 12")));
        assertThat(NativeFactGrid.resolve(1,lines,List.of())).extracting(NativeFactGrid.Fact::data)
                .containsExactly("总长度\t43mm","宽度\t23mm","极限电压\t<12V");
        lines.add(1,row(14,"PB92"));
        assertThat(NativeFactGrid.resolve(1,lines,List.of())).isEmpty();
    }

    @Test void matchingBothCoverEndpointsAndOrderedColumnsIsMandatory() {
        var grid=List.of(List.of("额定容量(Ah)","50","60","80"),List.of("峰值电流(A)","4","5","6"),
                List.of("额定电压(V)","3","4","5"));
        String layer="性能(实验条件下)\n额定容量(Ah) 50 60 80";
        List<String> out=new ArrayList<>();
        RatedSeries.project("CA9250-90Ah",layer,2,List.of(grid),out);
        assertThat(out).isEmpty();
        RatedSeries.project("CA9250-80Ah",layer,2,List.of(grid),out);
        assertThat(out).hasSize(1);
        assertThat(out.getFirst()).contains("CA92\tPDF p.2","峰值电流\t5A(@实验条件、60Ah档)");
    }

    @Test void chunkBoundaryCannotDetachCoordinates() {
        String data=SpecificationTable.encode("ZX12","PDF p.9",List.of("压力\t5bar\n@cell r2c1","电流\t3A\n@cell r3c1"));
        var chunks=SpecificationTable.blocks("data"+SpecificationTable.APPENDIX+data,false,45);
        assertThat(chunks).hasSize(2);
        assertThat(chunks.get(1)).contains("电流\t3A\n@cell r3c1");
    }

    @Test void compoundSearchTokenCannotReplaceLiteralModelIdentity() {
        String name="AZ2,8-P7/B";
        assertThat(SpecificationTable.subjects(name+" 的功率")).containsExactly(name);
        assertThat(CjkBigramSegmenter.compoundTerms(name)).containsExactly("AZ28P7B");
        assertThat(CjkBigramSegmenter.segment("# Specification: "+name+"\tText\n功率\t3W")).contains("AZ28P7B");
        assertThat(SpecificationTable.subjects("AZ28-P7/B")).doesNotContain(name);
    }

    @Test void longDocumentsCanSelectMoreThanSixUnresolvedPages() {
        List<PdfPageAnalysis.Page> pages=new ArrayList<>();
        StringBuilder body=new StringBuilder();
        for (int i=1;i<=62;i++) {
            String text=i%5==0?"型号 ZX"+i+"\n重量 4kg\n电流 3A":"使用说明";
            pages.add(PdfPageAnalysis.describe(i,body.length(),text,false));
            body.append(text);
        }
        assertThat(PdfPageAnalysis.select(body.toString(),pages)).hasSize(12)
                .extracting(PdfPageAnalysis.Page::number).contains(60);
    }

    @Test void reserveDigitalPagesEvenAfterManyScans() {
        var pages=new ArrayList<PdfPageAnalysis.Page>();
        var body=new StringBuilder();
        for (int i=1;i<=45;i++) {
            String text=i<=35?"":"型号 AC"+i+"\n长度 42mm\n重量 45kg";
            pages.add(PdfPageAnalysis.describe(i,body.length(),text,false));
            body.append(text);
        }
        assertThat(PdfPageAnalysis.select(body.toString(),pages)).hasSize(24)
                .extracting(PdfPageAnalysis.Page::number).contains(1,45);
    }

    @Test void wrappedRangeNoteMustSurviveProjection() {
        List<String> tables=new ArrayList<>();
        String base="型号 RD42\n使用温度 -3℃ 至 32℃（过热时\n自动关机";
        new DocumentRelations().page(10,base,tables);
        assertThat(tables).isEmpty();
        new DocumentRelations().page(10,base+"）",tables);
        assertThat(tables).singleElement().asString().contains("使用温度\t-3℃ ~ 32℃(@过热时自动关机)");
    }

    @Test void generatedTablesPreserveSparseCoordinatesAndUnits() {
        var random=new Random(786149);
        for (int i=0;i<50;i++) {
            int step=42+random.nextInt(36);
            int offset=random.nextInt(18);
            var lines=new ArrayList<List<Cell>>();
            lines.add(row(10,"型号","流量","","重量"));
            lines.add(row(20,"","10 bar","20 bar",""));
            lines.add(row(30,"","L/s","L/s","kg"));
            List<String> expected=new ArrayList<>();
            for (int r=3;r<10;r++) {
                int missing=random.nextInt(4);
                String[] values={"ZA"+(100+i*10+r),"","",""};
                for (int c=1;c<=3;c++) if (c!=missing) {
                    values[c]=String.valueOf(random.nextInt(2000)+1);
                    expected.add(values[0]+":"+r+":"+c+":"+(c==3?"重量\t"+values[c]+"kg":
                            "流量\t"+values[c]+"L/s(@"+(10*c)+"bar)"));
                }
                lines.add(row(10+r*10,values));
            }
            var transformed=lines.stream().map(line->line.stream()
                    .map(c->new Cell(offset+(c.x()-5)/60*step+4,c.y(),c.text())).toList()).toList();
            List<Edge> edges=new ArrayList<>();
            for (int c=0;c<=4;c++) edges.add(new Edge(offset+c*step,c==2?16:0,110));
            var facts=NativeFactGrid.resolve(2,transformed,edges);
            assertThat(facts).extracting(f->f.model()+":"+f.row()+":"+f.column()+":"+f.data())
                    .containsExactlyElementsOf(expected);
        }
    }

    @Test void measurementFormattingCannotHideConflictingSignsOrConditions() {
        assertThat(SpecificationTable.comparisonValue("-2 – 45 °C"))
                .isEqualTo(SpecificationTable.comparisonValue("-2–45℃"));
        for (String value:List.of("12 MA","1 2 mA","-12 mA","12 mA(@干燥)","<12 mA"))
            assertThat(SpecificationTable.comparisonValue(value)).isNotEqualTo("12mA");
    }

    @Test void capabilityRowRetainsProtocolAndRejectsAmbiguousModels() {
        var rows=new ArrayList<String>();
        String text="CD-WZ12系列\n软件规格\n支持ABC通讯协议，最大节点数为8";
        new GridEvidence().page(9,text,List.of(),rows);
        assertThat(rows).singleElement().asString().contains("最大节点数\t8(@ABC通讯协议)");
        rows.clear();
        new GridEvidence().page(9,"JK52\n"+text,List.of(),rows);
        assertThat(rows).isEmpty();
    }

    @Test void verbatimFallbackIncludesExceptionsAndNeverApprovesGeneratedText() {
        String note="外观检查。\n装配支架必须使用双面胶带固定，避免损伤。\n但返工件禁止粘贴。\n附录";
        var result=EvidenceRecovery.find("装配支架如何固定？","请使用双面胶带固定装配支架，避免损伤。",List.of(note));
        assertThat(result).isPresent();
        assertThat(result.orElseThrow()).contains("但返工件禁止粘贴").doesNotContain("请使用");
    }

    @Test void categoryHeadingDoesNotRenameACompleteField() {
        var lines=List.of(row(10,"型号","电气参数","","机械参数"),row(20,"","电流","功率","重量"),
                row(30,"","A","W","kg"),row(40,"JR76","3","45","9"));
        var edges=List.of(new Edge(0,0,60),new Edge(60,0,60),new Edge(120,16,60),
                new Edge(180,0,60),new Edge(240,0,60));
        var facts=NativeFactGrid.resolve(3,lines,edges);
        assertThat(facts).extracting(NativeFactGrid.Fact::data).startsWith("电流\t3A","功率\t45W");
        assertThat(facts.getFirst().anchor()).contains("r0c1-2","r1c1-1");
    }
}

package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class MatrixEvidenceTest {
    private static Cell c(int x,int y,String s) { return new Cell(x,y,s); }
    @Test void bindsCenteredLabelAndUnitToEachVariantAndRequiresBothLimits() {
        var lines=List.of(List.of(c(5,5,"3.1 标准条件")),
                List.of(c(180,20,"最小值"),c(240,20,"最大值"),c(290,20,"单位")),
                List.of(c(85,35,"DY81、DY82"),c(181,35,"–7"),c(241,35,"8")),
                List.of(c(5,45,"工作压力"),c(290,45,"kPa")),
                List.of(c(85,55,"DY83"),c(181,55,"4"),c(241,55,"10")));
        List<String> out=new ArrayList<>();
        RangeMatrix.project(7,lines,out);
        assertThat(out).hasSize(3);
        assertThat(out.get(1)).contains("DY82\tPDF p.7","工作压力\t-7kPa~8kPa(@标准条件)");
        assertThat(out.getLast()).contains("4kPa~10kPa");
        var broken=new ArrayList<>(lines);
        broken.set(4,List.of(c(85,55,"DY83"),c(181,55,"4")));
        out.clear();
        RangeMatrix.project(7,broken,out);
        assertThat(out).isEmpty();
    }
    @Test void continuationSurvivesPageNumberAndRejectsDuplicateOperatingPoint() {
        var cursor=new AlignedTableCursor();
        List<String> out=new ArrayList<>();
        var title=List.of(c(10,10,"Model"),c(100,10,"Condition(V)"),c(200,10,"Mass(kg)"));
        var row=List.of(c(10,25,"DJ04"),c(100,25,"12"),c(200,25,"4"));
        cursor.page(1,List.of(title,row,List.of(c(10,44,"DJ04"),c(100,44,"18"),c(200,44,"5")),List.of(c(91,99,"Page 1"))),out);
        cursor.page(2,List.of(List.of(c(10,5,"Continued")),List.of(c(10,25,"DJ04"),c(100,25,"22"),c(200,25,"8"))),out);
        cursor.page(3,List.of(List.of(c(10,5,"Continued")),row),out);
        assertThat(out).hasSize(3);
        assertThat(out.getLast()).contains("PDF p.2","Mass\t8kg(@22V)","headerPage=1");
    }
    @Test void equivalentRangeNeedsTheRightUnitsAndAllEndpoints() {
        String q="RT23的工作温度是多少？";
        String direct="匹配到以下原文，请核对适用条件。\n\n`RT23 · PDF p.2 · 工作温度 -5℃~45℃`";
        var evidence=List.of("# Specification: RT23\tPDF p.2\n工作温度\t-5℃~45℃");
        assertThat(KnowledgeFactGuard.preferModel(q,"RT23的工作温度范围是-5.0摄氏度到45°C。",direct,evidence)).isTrue();
        for(String s:List.of("5℃~45℃","-5℃~45V","-5℃~45.1℃","-5℃~45℃且无例外"))
            assertThat(KnowledgeFactGuard.preferModel(q,"RT23的工作温度为"+s,direct,evidence)).isFalse();
    }
    @Test void preferBoundOperatingPointOverHighScoringNeighbor() {
        var right=RetrievalResult.builder().chunkPid("a").content("# Specification: XF77\tPDF p.3\n输出功率\t15W(@24V)").hybridScore(0.31).build();
        var wrong=RetrievalResult.builder().chunkPid("b").content("# Specification: XF77\tPDF p.4\n输出功率\t19W(@48V)").hybridScore(0.8).build();
        assertThat(new QueryRewriteService(new com.auraboot.framework.rag.config.SynonymConfig()).rerank(List.of(wrong,right),"XF77在24V下的输出功率是多少？",1)).containsExactly(right);
    }
}

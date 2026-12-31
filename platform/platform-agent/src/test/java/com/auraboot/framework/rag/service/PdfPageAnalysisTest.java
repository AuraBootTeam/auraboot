package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.dto.RetrievalResult;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class PdfPageAnalysisTest {
    private static final List<List<String>> START=List.of(List.of("型号","AJ11","AJ12"),
            List.of("流量","10L","15L"));
    private static final List<List<String>> CONT=List.of(List.of("压力","3Pa","4Pa"),
            List.of("功率","","10W"));

    @Test void distinguishesEmptyBrokenAndOrdinaryTechnicalText() {
        assertThat(PdfPageAnalysis.quality("  \n")).isEqualTo(PdfPageAnalysis.Quality.EMPTY);
        for (String text:List.of("\ufffd".repeat(12),"臏蛊锛鬲觇".repeat(18),"\ue001".repeat(20)))
            assertThat(PdfPageAnalysis.quality(text)).isEqualTo(PdfPageAnalysis.Quality.BROKEN);
        for (String text:List.of("控制器的输出电压为 24V。".repeat(10),"50 Hz ±1% / 100 Ω",
                "A very long English maintenance manual. ".repeat(10)))
            assertThat(PdfPageAnalysis.quality(text)).isEqualTo(PdfPageAnalysis.Quality.NATIVE);
    }

    @Test void replacesOnlyTheBrokenPageAndDropsOnlyItsInvalidProjections() {
        String good="原文额定电流 8A\n",bad="\ufffd".repeat(20);
        var pages=List.of(PdfPageAnalysis.describe(1,0,good,true),PdfPageAnalysis.describe(2,good.length(),bad,false));
        var replacement=new PdfPageAnalysis.Result("恢复后的内容",.99,1,List.of());
        var tables=new ArrayList<>(List.of("# Specification: AJ11\tPDF p.1\n电流\t8A",
                "# Specification: AJ12\tPDF p.2\n电压\t1V"));
        assertThat(PdfPageAnalysis.merge(good+bad,pages,Map.of(1,replacement,2,replacement),tables))
                .isEqualTo(good+"恢复后的内容\n");
        assertThat(tables).hasSize(1).first().asString().contains("AJ11");
        assertThat(PdfPageAnalysis.merge(good+bad,pages,Map.of(),tables)).isEqualTo(good+bad);
    }

    @Test void inheritsOnlyOnExplicitContinuationAndKeepsSparseCoordinates() {
        var engine=new GridEvidence();
        List<String> result=new ArrayList<>();
        engine.page(1,"产品参数",List.of(START),result);
        engine.page(2,"续表",List.of(CONT),result);
        assertThat(result).hasSize(4);
        assertThat(result.get(2)).contains("AJ11","3Pa","p.2").doesNotContain("10W");
        assertThat(result.getLast()).contains("AJ12","4Pa","10W");
        engine.page(3,"续表",List.of(CONT),result);
        assertThat(result).hasSize(4);
    }

    @Test void resetsAtConflictingTitleGapOrDifferentColumnCount() {
        for (String title:List.of("另一张表","续表\nAJ88","续表")) {
            var g=new GridEvidence();
            List<String> rows=new ArrayList<>();
            g.page(5,"参数",List.of(START),rows);
            g.page(title.equals("续表")?7:6,title,List.of(CONT),rows);
            assertThat(rows).hasSize(2);
        }
        var g=new GridEvidence();
        List<String> rows=new ArrayList<>();
        g.page(1,"参数",List.of(START),rows);
        g.page(2,"续表",List.of(List.of(List.of("压力","1Pa"),List.of("重量","5kg"))),rows);
        assertThat(rows).hasSize(2);
    }

    @Test void scopesConditionsAndDoesNotTreatAFollowingSectionAsANote() {
        var g=new GridEvidence();
        List<String> result=new ArrayList<>();
        g.page(1,"AF77\n产品参数\n长度 12mm\n1)\n外观\n工作条件：冷态\n扭矩 5Nm\n压力 3Pa",List.of(),result);
        assertThat(result.getFirst()).contains("扭矩\t5Nm(@冷态)","压力\t3Pa(@冷态)").doesNotContain("@外观");
        result.clear();
        g.page(2,"AF77\n产品参数\n压力 3Pa\n电压 4V\n例外：特殊电源",List.of(),result);
        assertThat(result).isEmpty();
    }

    @Test void bindsOperatingPointsAndPreservesExplicitReorderedClaim() {
        List<String> blocks=new ArrayList<>();
        new GridEvidence().page(4,"表 3 ABmicro Pro 产品参数\n压力 20%湿度 15Pa\n50%湿度 9Pa",List.of(),blocks);
        var source=blocks.getFirst();
        var hits=List.of(RetrievalResult.builder().documentPid("a").content(source).build());
        String q="ABmicro Pro 在50%湿度下的压力是多少？";
        String direct=SpecificationTable.quote(q,hits);
        assertThat(direct).contains("9Pa").doesNotContain("15Pa");
        assertThat(KnowledgeFactGuard.preferModel(q,"在50%湿度下，ABmicro Pro 的压力为 9 Pa。",direct,blocks)).isTrue();
        assertThat(KnowledgeFactGuard.preferModel(q,"在20%湿度下，ABmicro Pro 的压力为9Pa。",direct,blocks)).isFalse();
        assertThat(SpecificationTable.quote(q.replace("50%","5%"),hits)).startsWith("暂未找到");
    }
}

package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class MeasurementEvidenceTest {
    @Test void distinguishQuantitiesAndExplicitIdentifiers() {
        for(String unit:List.of("mm","cm","V","mA","kPa","MPa","kHz","rpm","kg","ms","mm/s","m/s","Hz","mV","W","kW"))
            for(int i=1;i<=50;i++) {
                String point=i+".5"+unit;
                assertThat(KnowledgeScope.codes("KZ-91 在"+point+"下")).containsExactly("KZ-91");
                assertThat(KnowledgeScope.codes("批次："+point)).containsExactly(point.toUpperCase(Locale.ROOT));
            }
        assertThat(KnowledgeScope.codes("工单 12V 使用 AX-12mm 型号 32A")).containsExactly("12V","AX-12MM","32A");
    }

    @Test void pageCardKeepsBranchesAndBreaksOnUnmarkedPages() {
        var cursor=new ParameterCard();
        List<String> out=new ArrayList<>();
        cursor.project(1,"FT 101-X-…\n电压 12 V\n偏差：\n横向 0.15 mm\n纵向 0.35 mm",List.of(),out);
        cursor.project(2,"续表\n功率 8 W\n电流 10 mA",List.of(),out);
        cursor.project(3,"功率 9 W\n电流 20 mA",List.of(),out);
        cursor.project(4,"续表\n功率 9 W\n电流 20 mA",List.of(),out);
        assertThat(out).hasSize(2);
        assertThat(out.getFirst()).contains("FT 101-X\tPDF p.1","偏差\t0.15mm(@横向)","偏差\t0.35mm(@纵向)");
        assertThat(out.getLast()).contains("PDF p.2","功率\t8W");
    }

    @Test void ambiguousCardsNeverCreateSyntheticFacts() {
        for(String title:List.of("Flash 8MB","CH4","RQ-7\nRQ-8","型号 RT34\n仅限室内","型号 RT34\n电压 30 V")) {
            List<String> out=new ArrayList<>();
            new ParameterCard().project(1,title+"\n电压 10 V\n重量 12 kg",List.of(),out);
            assertThat(out).isEmpty();
        }
    }

    @Test void preserveSparseVisualColumnsAndRejectRaggedRows() {
        var grid=new ArrayList<>(List.of(List.of("型号","QP44","QP45"),List.of("质量","3 kg","4 kg"),
                List.of("电压","12 V",""),List.of("功率","","7 W")));
        List<String> out=new ArrayList<>();
        new ParameterCard().project(5,"",List.of(grid),out);
        assertThat(out).hasSize(2);
        assertThat(out.getFirst()).contains("QP44","12V").doesNotContain("7W");
        assertThat(out.getLast()).contains("QP45","7W").doesNotContain("12V");
        grid.add(List.of("转速","300 rpm"));
        out.clear();
        new ParameterCard().project(6,"",List.of(grid),out);
        assertThat(out).isEmpty();
    }

    @Test void preserveEquivalentQuantitiesButNeverSwapScalePolarityOrOperatingPoint() {
        var source=List.of("# Specification: AC41\tPDF p.8\n压差\t1.5kPa(@低速)");
        String q="AC41在低速下的压差是多少？";
        String quote="匹配到以下原文，请核对适用条件。\n\n`AC41 · PDF p.8 · 压差 1.5kPa(@低速)`";
        assertThat(KnowledgeFactGuard.preferModel(q,"AC41的压差是1500Pa（低速）。",quote,source)).isTrue();
        for(String wrong:List.of("AC41的压差是150Pa（低速）","AC41的压差是1500Pa（高速）",
                "AC41在低速下的压差为-1500Pa","AC41在低速下的压差为1500W","AC41的压差是1500Pa"))
            assertThat(KnowledgeFactGuard.preferModel(q,wrong,quote,source)).isFalse();
    }
}

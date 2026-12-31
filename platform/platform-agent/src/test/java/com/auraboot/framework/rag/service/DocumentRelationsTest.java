package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import org.junit.jupiter.api.Test;
import java.util.*;
import static org.assertj.core.api.Assertions.assertThat;

class DocumentRelationsTest {
    @Test void keyPagesCompeteAcrossDocument() {
        StringBuilder text=new StringBuilder();
        List<PdfPageAnalysis.Page> pages=new ArrayList<>();
        for (int i=1;i<=20;i++) {
            String layer=i==19?"型号 QA51\n电流 10A\n直径 34mm":i==20?"转速 12rpm\n频率 20Hz\n电压 3V":"技术规格 123456789";
            pages.add(PdfPageAnalysis.describe(i,text.length(),layer,false));
            text.append(layer);
        }
        var chosen=PdfPageAnalysis.select(text.toString(),pages);
        assertThat(chosen).hasSize(6).extracting(PdfPageAnalysis.Page::number).startsWith(19,20);
    }

    @Test void scopedContinuationKeepsConditionsAndStopsAtNewSection() {
        var doc=new DocumentRelations();
        List<String> out=new ArrayList<>();
        doc.page(7,"泵组用户手册\n型号 QA51\n工况：冷态\n电压 20V\n转速 3rpm",out);
        doc.page(8,"泵组用户手册\n流量 10L\n功率 5W\n另一设备\n流量 9L",out);
        assertThat(out).hasSize(2);
        assertThat(out.getLast()).contains("QA51","PDF p.8","5W(@冷态)").doesNotContain("9L");
        doc.page(9,"续表\n流量 45L\n功率 55W",out);
        assertThat(out).hasSize(2);
    }

    @Test void resetsAcrossGapsTitlesAndUnresolvedExceptions() {
        for (String title:List.of("其他使用说明书","续表\n仅限高温","续表\n型号 未知")) {
            var doc=new DocumentRelations();
            List<String> out=new ArrayList<>();
            doc.page(2,"泵组用户手册\n型号 QA51\n电流 5A\n功率 8W",out);
            doc.page(3,title+"\n电流 7A\n功率 6W",out);
            doc.page(5,"续表\n电流 7A\n功率 6W",out);
            assertThat(out).hasSize(1);
        }
    }

    @Test void distinguishesSharedAndPerColumnSpecifications() {
        var out=new ArrayList<String>();
        new DocumentRelations().page(1,"适用于所有型号\nPX31 PX32\n端口 3 7\n速率 20Hz 冷态，15Hz 热态",out);
        assertThat(out).hasSize(2);
        assertThat(out.getFirst()).contains("端口\t3","15Hz(@热态)").doesNotContain("端口\t7");
        assertThat(out.getLast()).contains("端口\t7","20Hz(@冷态)");
    }

    @Test void ignoresUnrelatedBlocksButRejectsContradictions() {
        String q="QA51 的长度是多少？",a="QA51 的长度为 30mm。";
        String direct="匹配到以下原文\n\n`QA51 · PDF p.3 · 长度 30mm`";
        var block="# Specification: QA51\tPDF p.3\n长度\t30mm";
        assertThat(KnowledgeFactGuard.preferModel(q,a,direct,List.of(block,"# Specification: QA52\tPDF p.8\n长度\t2mm"))).isTrue();
        assertThat(KnowledgeFactGuard.preferModel(q,a,direct,List.of(block,block.replace("30","40")))).isFalse();
        assertThat(KnowledgeFactGuard.preferModel(q,a+"最高50mm",direct,List.of(block))).isFalse();
    }

    @Test void independentScorePreservesPolarityScopeAndCardinality() {
        String expected="@fact QK20||电流|≤0.5A|冷态";
        assertThat(SemanticFactScore.matches(expected,"在冷态下，QK20 的电流为不超过500mA。")).isTrue();
        for (String s:List.of("热态下电流为≤0.5A","冷态下电流为0.5A","冷态下电流为≤0.5mA","冷态下电流为≤0.5A。电压为4V"))
            assertThat(SemanticFactScore.matches(expected,"QK20在"+s)).isFalse();
        assertThat(SemanticFactScore.matches("@fact QK20||端口|4|","QK20有4个端口")).isTrue();
    }

    @Test void familyTitleAtFooterBindsSharedTableOnly() {
        var out=new ArrayList<String>();
        new DocumentRelations().page(3,"说明 值\n标称频率 40Hz\n阻抗 5Ω at 10V\nPQ 32 与 PQ 33 型放大器\n© 2026",out);
        assertThat(out).hasSize(2).allSatisfy(s->assertThat(s).contains("阻抗\t5Ω(@10V)"));
    }
}

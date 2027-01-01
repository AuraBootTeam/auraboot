package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class CoordinateTableTest {
    private List<List<CoordinateTable.Box>> rows(String... lines) {
        var rows=new ArrayList<List<CoordinateTable.Box>>();
        for(var line:lines) {
            var row=new ArrayList<CoordinateTable.Box>();
            int x=0;
            for(var cell:line.split(";",-1)) {
                if(!cell.isEmpty()) row.add(new CoordinateTable.Box(x,x+20,rows.size()*12,cell));
                x+=80;
            }
            rows.add(row);
        }
        return rows;
    }
    private String tables(String... lines) {
        var out=new ArrayList<String>();
        CoordinateTable.project(3,rows(lines),out);
        return String.join("\n",out);
    }

    @Test void verticalModelsWithHeaderUnitsAndSparseFields() {
        String s=tables("型号;温度(℃);流量(L/min);压力(kPa)","VX-44;20;;45","VX-77;25;33;55");
        assertThat(s).contains("VX-44\tPDF p.3\n温度\t20℃\n压力\t45kPa","流量\t33L/min\n压力\t55kPa");
    }

    @Test void modelColumnsWithContradictoryValuesAreQuarantined() {
        String s=tables("参数;QP-66;QP-89","质量;21kg;33kg","长度;9cm;13cm","质量;20kg;33kg");
        assertThat(s).doesNotContain("QP-66").contains("QP-89","长度\t13cm");
    }

    @Test void sparseStatisticsAndRepeatedConditionsKeepTheirOwnSubjects() {
        String s=tables("PR-41","参数;条件;最小;典型;最大;单位","转速;Ta≥20℃;;80;89;rpm",";Ta<20℃;;60;;rpm");
        assertThat(s).contains("典型转速\t80rpm(@Ta≥20℃)","典型转速\t60rpm(@Ta<20℃)","最大转速\t89rpm(@Ta≥20℃)").doesNotContain("最小转速");
        assertThat(ConditionGraph.requested("PR-41 在 Ta>=20°C 下的典型转速")).isEqualTo("Ta≥20℃");
        assertThat(SpecificationTable.subjects("PR-41 在 480V AC-5 下的电流")).containsExactly("PR-41");
    }

    @Test void exactSourceRetainsEquivalentPredicatesButNeverRebindsQuantity() {
        String q="RG-63的最大距离是多少？";
        String direct="匹配到以下原文，请核对适用条件。\n\n`RG-63 · PDF p.4 · 最大距离 12000m`";
        var evidence=List.of("# Specification: RG-63\tPDF p.4\n最大距离\t12000m");
        for(String a:List.of("RG-63的距离最大值为12,000m。","根据表格数据，RG-63的最大距离是12000米。"))
            assertThat(KnowledgeFactGuard.preferModel(q,a,direct,evidence)).as(a).isTrue();
        for(String a:List.of("RG-63的距离最小值为12,000m。","RG-63的最大距离是12,00m","RG-64的最大距离是12000米","RG-63的最大距离是12000毫米"))
            assertThat(KnowledgeFactGuard.preferModel(q,a,direct,evidence)).isFalse();
    }

    @Test void chunkCutsAreValidUtf8() {
        for(int width=1;width<=16;width++) for(int overlap=0;overlap<width;overlap++)
            for(var part:new ChunkingService().chunk("𝑥𠮷ABC𝑦\n\n𠮷𝑥".repeat(10),width,overlap,false))
                assertThat(StandardCharsets.UTF_8.newEncoder().canEncode(part.content())).isTrue();
    }

    @Test void partialProjectionDoesNotSuppressTechnicalPage() {
        String s="Electrical characteristics\n"+"10 V   25 mA\n".repeat(8);
        var p=PdfPageAnalysis.describe(1,0,s,true);
        assertThat(PdfPageAnalysis.select(s,List.of(p))).containsExactly(p);
    }
}

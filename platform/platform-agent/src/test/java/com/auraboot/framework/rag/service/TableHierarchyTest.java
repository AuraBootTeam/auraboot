package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class TableHierarchyTest {
    private List<RetrievalResult> matrix(float center,String other) {
        List<List<Cell>> lines=List.of(
                List.of(new Cell(10,10,"TR90系列")),
                List.of(new Cell(10,20,"项目"),new Cell(120,20,"TR91"),new Cell(270,20,"TR92")),
                List.of(new Cell(120,30,"电压：5V"),new Cell(270,30,"电压：8V")),
                List.of(new Cell(10,center,"CH7输出特性")),
                List.of(new Cell(120,50,"电流：3A"),new Cell(270,50,other)),
                List.of(new Cell(10,60,"通用规格")),
                List.of(new Cell(10,70,"尺寸"),new Cell(140,70,"100×80mm")),
                List.of(new Cell(10,80,"净重"),new Cell(140,80,"20kg")));
        List<String> tables=new ArrayList<>();
        TableHierarchy.extract(lines,8,tables);
        return tables.stream().map(t->RetrievalResult.builder().content(t).documentPid("guide").build()).toList();
    }

    @Test void inheritsCommonRowsButBindsValuesToTheirOwnColumn() {
        var rows=matrix(40,"电流：4A");
        var q=new KnowledgeScope("TR92 CH7 输出电流是多少？");
        assertThat(q.sourceExcerpt(q.parameterRows(rows))).contains("4A","TR92","CH7").doesNotContain("3A");
        assertThat(SpecificationTable.quote("TR91 净重是多少？",rows)).contains("20kg","TR90系列");
        assertThat(SpecificationTable.quote("TR90 净重是多少？",rows)).contains("20kg");
        assertThat(SpecificationTable.quote("TR90 CH7 输出电流是多少？",rows)).startsWith("暂未找到");
    }

    @Test void rejectsMisalignedAndInconsistentSpans() {
        for (var rows:List.of(matrix(45,"电流：4A"),matrix(40,"功率：4W"),matrix(40,"电流：4V")))
            assertThat(SpecificationTable.matchingRows("TR92 CH7 输出电流是多少？",rows)).isEmpty();
    }

    @Test void sectionConditionsSurviveChunkingAndStopAtModelBoundary() {
        String body="型号：TR42\n工作条件：冷态\n转速：50rpm\n\n压力：10kPa\n型号：TR43\n压力：30kPa";
        var rows=SpecificationTable.blocks(body,false,35);
        assertThat(rows).anyMatch(s->s.contains("TR42") && s.contains("10kPa · 冷态"));
        assertThat(rows).anyMatch(s->s.contains("TR43") && s.contains("30kPa") && !s.contains("冷态"));
        assertThat(SectionFacts.project("型号：TR42\n转速：50rpm\n例外：高温停机")).isEmpty();
    }
}

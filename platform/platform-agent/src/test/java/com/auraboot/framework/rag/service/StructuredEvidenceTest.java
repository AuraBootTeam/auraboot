package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class StructuredEvidenceTest {
    @Test void sparseCellsKeepTheirColumnAcrossGutterLabels() {
        var rows=List.of(
                List.of(new Cell(10,10,"型号"),new Cell(100,10,"PX11"),new Cell(160,10,"PX12"),new Cell(220,10,"PX13")),
                List.of(new Cell(40,20,"功率"),new Cell(100,20,"6W"),new Cell(160,20,"7W"),new Cell(220,20,"8W")),
                List.of(new Cell(40,30,"电压"),new Cell(100,30,"3V"),new Cell(160,30,"4V"),new Cell(220,30,"5V")),
                List.of(new Cell(10,35,"输出")),
                List.of(new Cell(40,40,"电流"),new Cell(99,40,"2A"),new Cell(221,40,"3A")),
                List.of(new Cell(40,50,"误差"),new Cell(128,50,"2%"),new Cell(220,50,"4%")));
        List<String> tables=new ArrayList<>();
        AnchoredGrid.extract(rows,3,tables);
        assertThat(tables).hasSize(3);
        assertThat(tables.get(1)).contains("PX12","7W").doesNotContain("电流");
        assertThat(tables.getLast()).contains("PX13","3A");
        assertThat(tables).noneMatch(s->s.contains("误差"));
    }

    private static RetrievalResult hit(String value) {
        return RetrievalResult.builder().documentPid("d")
                .content(SpecificationTable.encode("ZX61","PDF p.6",List.of("输入电流\t"+value))).build();
    }

    @Test void conditionEdgesCannotBorrowAValueFromAnotherOperatingPoint() {
        var sources=List.of(hit("2A(@15 V)"),hit("3A(@18 V)"));
        assertThat(SpecificationTable.quote("ZX61 在18V下的输入电流是多少？",sources)).contains("3A").doesNotContain("2A");
        for (String q:List.of("ZX61 在8V下的输入电流是多少？","ZX61 输入电流是多少？","ZX61 在-18V下的输入电流是多少？"))
            assertThat(SpecificationTable.quote(q,sources)).startsWith("暂未找到");
        assertThat(SpecificationTable.quote("ZX61 在18V下的输入电流是多少？",
                List.of(hit("2A(@18 V)"),hit("3A(@18 V)")))).startsWith("暂未找到");
    }

    @Test void acceptsOnlyCompleteConditionedClaimsFromTheSamePage() {
        String question="ZX61 在18V下的输入电流是多少？";
        var row=hit("3A(@18 V)");
        String direct=SpecificationTable.quote(question,List.of(row));
        String good="ZX61 在18V下的输入电流为3A。";
        assertThat(KnowledgeFactGuard.preferModel(question,good,direct,List.of(row.getContent()))).isTrue();
        for (String bad:List.of(good.replace("18V","8V"),good.replace("在18V下",""),
                good.replace("3A","3mA"),good+"可长期过载。"))
            assertThat(KnowledgeFactGuard.preferModel(question,bad,direct,List.of(row.getContent()))).isFalse();
        assertThat(KnowledgeFactGuard.preferModel(question,good,direct,List.of(row.getContent().replace("p.6","p.8")))).isFalse();
    }

    @Test void conditionNumbersHaveTheirOwnTokenBoundaries() {
        String fact="@fact ZX61||电流|3A|8V";
        assertThat(RelationGrade.matches(fact,"ZX61 在8V下电流为3A")).isTrue();
        for (String c:List.of("18V","-8V","8VDC","8V/s"))
            assertThat(RelationGrade.matches(fact,"ZX61 在"+c+"下电流为3A")).isFalse();
    }

    @Test void rangesPreserveSignsAndEndpoints() {
        String fact="@fact ZX61||环境温度|-30℃~50℃|";
        assertThat(RelationGrade.matches(fact,"ZX61 环境温度 -30℃ — 50℃")).isTrue();
        assertThat(RelationGrade.matches(fact,"ZX61 环境温度 30℃ — 50℃")).isFalse();
        assertThat(RelationGrade.matches(fact,"ZX61 环境温度 -30℃ — 50℃/s")).isFalse();
    }

    @Test void bindsRepeatedPropertiesOnlyToThePageSubject() {
        List<String> tables=new ArrayList<>();
        UnitGrid.extract(List.of(List.of(new Cell(10,10,"PV88")),List.of(new Cell(10,20,"技术规格")),
                List.of(new Cell(10,30,"额定电流"),new Cell(100,30,"10A")),
                List.of(new Cell(10,40,"额定电压"),new Cell(100,40,"20V")),
                List.of(new Cell(10,50,"效率"),new Cell(100,50,"98%")),
                List.of(new Cell(10,60,"净重"),new Cell(140,60,"7kg"))),1,tables);
        assertThat(tables).hasSize(1);
        assertThat(tables.getFirst()).contains("PV88","效率\t98%").doesNotContain("7kg");
    }
}

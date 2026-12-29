package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import org.junit.jupiter.api.Test;
import java.util.*;
import static org.assertj.core.api.Assertions.assertThat;

class ChannelGridTest {
    private List<RetrievalResult> grid(String section,String value,String note) {
        List<String> tables=new ArrayList<>();
        ChannelGrid.extract(List.of(
                List.of(new Cell(20,10,section)),
                List.of(new Cell(180,30,"电压/电流"),new Cell(320,30,"过压保护")),
                List.of(new Cell(100,50,"CH1"),new Cell(180,50,"0至8V/2A"),new Cell(320,50,"9V")),
                List.of(new Cell(20,60,"ZX31/ZX32")),
                List.of(new Cell(100,70,"CH2"),new Cell(180,70,value),new Cell(320,70,"22V")),
                List.of(new Cell(20,90,note))),3,tables);
        return tables.stream().map(s->RetrievalResult.builder().content(s).documentPid("doc").build()).toList();
    }

    @Test void bindsJoinedHeaderModelAxisAndNote() {
        var rows=grid("直流输出（0℃-40℃）","0至-20V/3A","注：环境干燥");
        assertThat(rows).hasSize(4);
        assertThat(new KnowledgeScope("ZX31 和 ZX32 通道2 输出电压和电流").sourceExcerpt(rows))
                .contains("ZX31","ZX32","CH2","-20V","3A","注：环境干燥","0℃-40℃").doesNotContain("22V","8V");
        assertThat(SpecificationTable.quote("ZX32 CH1 过压保护",rows)).contains("9V").doesNotContain("8V");
    }

    @Test void incompleteOrMismatchedScopesAreNotQuoted() {
        var rows=grid("输出","20V/3A","注：一般");
        for (String q:List.of("CH3 输出电压","CH2 输入电压","CH2 额定电压","CH2 输出电流和湿度",
                "CH2 输出电流和功率","CH1 和 CH4 输出电压","和 ZX33 CH2 输出电流"))
            assertThat(SpecificationTable.quote("ZX31 "+q,rows)).as(q).startsWith("暂未找到");
        assertThat(SpecificationTable.quote("ZX31 CH1 输出电压",grid("输出","20V/3A","注：高温除外")))
                .startsWith("暂未找到");
        assertThat(ParameterAxis.covered("ZX31 输入电流","输出电流 3A")).isFalse();
    }

    @Test void combinedPowerCellRequiresTheSameRoleAndUnit() {
        String cell="XYZ20 · PDF p.2 · 电源输入 12V,2A`";
        assertThat(ParameterAxis.covered("输入电压和输入电流",cell)).isTrue();
        assertThat(ParameterAxis.covered("输出电压",cell)).isFalse();
        assertThat(ParameterAxis.covered("输入功率",cell)).isFalse();
        assertThat(ParameterAxis.covered("额定输入电压",cell)).isFalse();
    }

    @Test void sharedRoleIsLimitedToCoordinatedQuantities() {
        assertThat(ParameterAxis.covered("输出功率","输出电流为2A，功率为40W")).isTrue();
        assertThat(ParameterAxis.covered("输入电流","输入频率60Hz，电流0.5A")).isTrue();
        for (String text:List.of("输入频率60Hz。电流2A","输入频率60Hz，输出电流2A","输入频率60Hz，电流2V"))
            assertThat(ParameterAxis.covered("输入电流",text)).as(text).isFalse();
    }

    @Test void rejectsDriftPercentageAndMalformedUnits() {
        for (String section:List.of("温度系数（输出百分比+偏置）","输出精度","输出纹波"))
            assertThat(grid(section,"20V/3A","")).isEmpty();
        for (String value:List.of("2%+20V/3A","20A/3V","20V","20V/3A/1A"))
            assertThat(grid("输出",value,"")).isEmpty();
        assertThat(ParameterAxis.follows("CH1","Range2")).isFalse();
        assertThat(ParameterAxis.follows("Range1","档位2")).isTrue();
    }
}

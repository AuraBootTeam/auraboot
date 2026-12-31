package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class ModelColumnsTest {
    private List<RetrievalResult> parse(float offset,String second) {
        var lines=List.of(
                List.of(new Cell(10,20,"特性"),new Cell(180,20,"GX47"),new Cell(380,20,second)),
                List.of(new Cell(10,30,"CH4&CH5")),
                List.of(new Cell(10,40,"额定输出电压"),new Cell(180,40,"9V"),new Cell(380,40,"12V")),
                List.of(new Cell(10,50,"输出功率"),new Cell(180,50,"90W"),new Cell(380,50,"96W")),
                List.of(new Cell(10,60,"误差（10℃±2℃）"),new Cell(120,60,"电压：<1mV"),
                        new Cell(220,60,"电流：<3mA"),new Cell(320,60,"电压：<2mV"),new Cell(offset,60,"电流：<6mA")));
        var data=new ArrayList<String>();
        ModelColumns.extract(lines,2,data);
        return data.stream().map(s->RetrievalResult.builder().content(s).documentPid("manual").build()).toList();
    }

    @Test void bindsHorizontalModelsSubcolumnsAndExactOperatingPoint() {
        var rows=parse(420,"GX48");
        assertThat(rows).hasSize(8);
        assertThat(PageSpecs.quote("GX48 CH5 额定输出电压是多少？",rows)).contains("12V").doesNotContain("9V");
        assertThat(PageSpecs.quote("GX47 在 10℃±2℃ 时的电流误差是多少？",rows))
                .contains("<3mA","10℃±2℃").doesNotContain("6mA");
        assertThat(PageSpecs.quote("GX47 在 12℃±2℃ 时的电流误差是多少？",rows)).isNull();
        assertThat(PageSpecs.quote("GX47 CH7 额定输出电压是多少？",rows)).isNull();
        assertThat(SpecificationTable.quote("GX47 和 GX48 输出功率分别是多少？",rows))
                .contains("90W","96W");
    }

    @Test void rejectsShiftedSubcolumnsAndDuplicateModelNames() {
        assertThat(parse(550,"GX48")).hasSize(4);
        assertThat(parse(420,"GX47")).isEmpty();
    }
}

package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class RegionProjectionTest {
    @Test void joinsUnitAndRoleButNeverShiftsASparseRow() {
        var header=List.of(new Cell(90,10,"峰值功"),new Cell(150,10,"扭矩(Nm)"),new Cell(210,10,"压力(Pa)"));
        var units=List.of(new Cell(96,22,"率(W)"),new Cell(151,22,"(typ)"),new Cell(210,22,"(max)"));
        var lines=List.of(header,List.of(new Cell(10,16,"电机型号")),units,
                List.of(new Cell(10,36,"AX14"),new Cell(96,36,"9"),new Cell(151,36,"3"),new Cell(210,36,"8")),
                List.of(new Cell(10,52,"AX18"),new Cell(94,52,"6"),new Cell(211,52,"15")));
        List<String> result=new ArrayList<>();
        RowRegions.extract(lines,4,result);
        assertThat(result).hasSize(2);
        assertThat(result.getFirst()).contains("峰值功率\t9W","典型扭矩\t3Nm","最大压力\t8Pa");
        assertThat(result.getLast()).contains("最大压力\t15Pa").doesNotContain("扭矩");
    }

    @Test void bindsLabelWithParenthesizedSubjectToItsLocalTable() {
        var lines=List.of(List.of(new Cell(20,12,"设备型号"),new Cell(94,12,"净重"),new Cell(164,12,"长度")),
                List.of(new Cell(20,32,"TX31"),new Cell(94,32,"5kg"),new Cell(164,32,"30mm")),
                List.of(new Cell(20,46,"TX33"),new Cell(94,46,"7kg"),new Cell(164,46,"35mm")),
                List.of(new Cell(20,68,"厚度(TX31)"),new Cell(164,68,"2mm")),
                List.of(new Cell(20,88,"厚度(TX35)"),new Cell(164,88,"9mm")));
        List<String> result=new ArrayList<>();
        RowRegions.extract(lines,1,result);
        assertThat(result.getFirst()).contains("厚度\t2mm");
        assertThat(result.getLast()).doesNotContain("厚度");
        assertThat(result).noneMatch(s->s.contains("9mm"));
    }

    @Test void separatesParallelPropertiesAndRefusesCompetingModels() {
        var lines=new ArrayList<>(List.of(List.of(new Cell(10,10,"性能指标"),new Cell(195,10,"机械参数")),
                List.of(new Cell(12,30,"型号"),new Cell(80,30,"ZX91"),new Cell(200,30,"长度"),new Cell(260,30,"35mm")),
                List.of(new Cell(12,50,"压力"),new Cell(80,50,"3Pa"),new Cell(200,50,"净重"),new Cell(260,50,"2kg")),
                List.of(new Cell(12,70,"速度"),new Cell(80,70,"5m/s")),
                List.of(new Cell(12,90,"温度"),new Cell(80,90,"-10°"),new Cell(110,90,"C ~ 45°"),new Cell(150,90,"C"))));
        List<String> result=new ArrayList<>();
        PropertyPanels.extract(lines,3,result);
        assertThat(result.getFirst()).contains("压力\t3Pa","净重\t2kg","温度\t-10°C~45°C");
        lines.add(List.of(new Cell(200,110,"型号"),new Cell(260,110,"ZX93")));
        result.clear();
        PropertyPanels.extract(lines,3,result);
        assertThat(result).isEmpty();
    }
}

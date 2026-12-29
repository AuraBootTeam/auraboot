package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class UnitGridTest {
    @Test void separatesSideBySideTablesAndCarriesTheUnitRow() {
        var lines=List.of(
                List.of(new Cell(110,10,"额定功率"),new Cell(350,10,"净重")),
                List.of(new Cell(10,15,"型号"),new Cell(230,15,"设备型号（SIZE-B）")),
                List.of(new Cell(110,20,"(kW)"),new Cell(350,20,"(kg)")),
                List.of(new Cell(15,40,"ZX12"),new Cell(111,40,"60"),new Cell(235,40,"ZX22"),new Cell(351,40,"4.2")));
        List<String> result=new ArrayList<>();
        UnitGrid.extract(lines,6,result);
        assertThat(result).hasSize(2);
        assertThat(result.getFirst()).contains("ZX12","60kW").doesNotContain("ZX22","4.2kg");
        assertThat(result.getLast()).contains("ZX22","4.2kg").doesNotContain("ZX12","60kW");
    }

    @Test void refusesAmbiguousCellsAndMismatchedDimensions() {
        List<String> result=new ArrayList<>();
        UnitGrid.extract(List.of(
                List.of(new Cell(10,10,"型号"),new Cell(100,10,"输入电压"),new Cell(200,10,"净重")),
                List.of(new Cell(100,20,"(A)"),new Cell(200,20,"(kg)")),
                List.of(new Cell(12,40,"AF80"),new Cell(101,40,"5"),new Cell(190,40,"3"),new Cell(210,40,"5"))),1,result);
        assertThat(result).isEmpty();
    }

    @Test void foldsOnlyRadicalsAndPreservesPhysicalSymbols() {
        assertThat(UnitGrid.radicals("⼯作温度 -20℃ µm ²")).isEqualTo("工作温度 -20℃ µm ²");
        assertThat(SpecificationTable.subjects("GS-MX902 的净重")).containsExactly("GS-MX902");
    }
}

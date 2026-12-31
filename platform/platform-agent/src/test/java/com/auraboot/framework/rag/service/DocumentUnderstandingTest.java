package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class DocumentUnderstandingTest {
    @Test void heldOutInflectionsAndCompetingClasses() {
        assertThat(RoleTable.classify("Measurement conditions")).isEqualTo(RoleTable.Role.CONDITION);
        assertThat(RoleTable.classify("Electrical characteristics")).isEqualTo(RoleTable.Role.FIELD);
        var ambiguous=new HeaderModel(List.of(new HeaderModel.Sample(RoleTable.Role.MIN,"limit"),
                new HeaderModel.Sample(RoleTable.Role.MAX,"limit")));
        assertThat(ambiguous.predict("limit")).isEqualTo(RoleTable.Role.UNKNOWN);
        assertThat(RoleTable.classify("Warranty period")).isEqualTo(RoleTable.Role.UNKNOWN);
    }
    @Test void measurementsRetainOriginPrecisionAndCondition() {
        var f=ManufacturingFact.of("XS-450","温度","满载","−12.00","℃",4,3,2,"native");
        assertThat(f.quantity()).isEqualTo("-12.00℃");
        assertThat(f.condition()).isEqualTo("满载");
        assertThat(f.page()).isEqualTo(4);
        assertThatThrownBy(()->ManufacturingFact.of("XS-450","温度","","9","",4,1,1,"native"))
                .isInstanceOf(IllegalArgumentException.class);
    }
    @Test void fallbackReferencesPageWithoutInventingBinding() {
        var pages=new PageEvidence();
        String layer="Parameters\nRX-432 12V 3A\nRX-433 24V 4A";
        pages.add(6,layer);
        var text=pages.append(layer,List.of());
        var chunks=new ChunkingService().chunk(text,400,30,false);
        assertThat(chunks).hasSize(2);
        assertThat(chunks.getLast().content()).startsWith("PDF p.6").contains(layer).doesNotContain("# Specification");
        assertThat(pages.append(layer,List.of("# Specification: RX-432\tPDF p.6\n电压\t12V"))).isEqualTo(layer);
    }
    @Test void aPartialLabelCannotChangeDimensions() {
        var row=RetrievalResult.builder().content("# Specification: XY-407\tPDF p.7\n输出功率\t15W").build();
        assertThat(SpecificationTable.quote("XY-407的输出功率是多少？",List.of(row))).startsWith("匹配");
        for(var unit:List.of("电压","电流","频率","温度"))
            assertThat(SpecificationTable.quote("XY-407的输出功率对应"+unit+"是多少？",List.of(row)))
                    .doesNotStartWith("匹配");
    }
}

package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class TableNotesTest {
    private final Set<String> series=Set.of("TX-31","TX-32","TX-33");
    private final String note="注：压力在15℃时测量，TX-31/32为最大值，其余产品取额定值。";

    @Test void requiresAClosedExceptionListAndOneOperatingPoint() {
        var result=TableNotes.resolve(note,"压力",series).orElseThrow();
        assertThat(result.roles()).containsEntry("TX-31","最大").containsEntry("TX-32","最大")
                .containsEntry("TX-33","额定");
        assertThat(result.condition()).isEqualTo("15℃");
        for (String bad:List.of(note.replace("/32","/35"),note.replace("15℃","15℃时及30℃"),
                note.replace("其余产品","部分产品"),note.replace("压力","温度"),
                note.replace("为最大","不为最大"),note+"另有例外。"))
            assertThat(TableNotes.resolve(bad,"压力",series)).isEmpty();
    }

    @Test void checksProductExpressionsWithoutEvaluationOrImplicitConversion() {
        var q="BX19 的最大LOAD是多少？";
        var value="BX19 的最大LOAD为4×3kg。";
        var direct="匹配到以下原文。\n`BX19 · PDF p.7 · 最大LOAD 4×3kg`";
        var evidence=List.of("# Specification: BX19\tPDF p.7\n最大LOAD\t4×3kg");
        assertThat(KnowledgeFactGuard.preferModel(q,value,direct,evidence)).isTrue();
        for (var wrong:List.of("12kg","4×3g","3×4kg","4×3kg以上"))
            assertThat(KnowledgeFactGuard.preferModel(q,value.replace("4×3kg",wrong),direct,evidence)).isFalse();
        var expected="@fact BX19||最大LOAD|4×3kg|";
        assertThat(RelationGrade.matches(expected,direct)).isTrue();
        assertThat(RelationGrade.matches(expected,"BX19 BX21 最大LOAD 4×3kg")).isFalse();
    }
}

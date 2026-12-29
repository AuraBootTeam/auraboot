package com.auraboot.framework.aurabot.service;

import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeSheetClaimTest {
    private static final String Q="BP17 的长度是多少mm？";
    private static final String QUOTE="匹配到以下原文，请核对适用条件。\n\n`# Sheet: 装配 · [Row 6] · BP17 · 长度(mm) = 21mm`";
    private static final String SOURCE="# Sheet: 装配\n[Row 1]\t编号\t长度(mm)\t宽度(mm)\n[Row 6]\tBP17\t21\t16";
    @Test void matchOneRowAndColumn() {
        assertThat(KnowledgeFactGuard.canCompare(Q,QUOTE,List.of(SOURCE))).isTrue();
        assertThat(KnowledgeFactGuard.preferModel(Q,"BP17 的长度为21毫米。",QUOTE,List.of(SOURCE))).isTrue();
        assertThat(KnowledgeFactGuard.preferModel("BP17 的长度是多少毫米？","BP17 的长度为21毫米。",QUOTE,List.of(SOURCE))).isTrue();
        assertThat(KnowledgeFactGuard.canCompare("BP17 的长度上限是多少？",QUOTE,List.of(SOURCE))).isFalse();
        for (String wrong:List.of("BP17的长度为16mm","BP17的宽度为21mm","BP17的长度为21cm","BP171的长度为21mm",
                "BP17的长度为21mm，宽度为16mm","BP17的长度不为21mm"))
            assertThat(KnowledgeFactGuard.preferModel(Q,wrong,QUOTE,List.of(SOURCE))).isFalse();
    }
    @Test void rejectAmbiguityQualificationsAndDetachedData() {
        for (String source:List.of(SOURCE+"\n[Row 7]\tBP17\t12\t13",SOURCE.replace("宽度(mm)","条件"),
                SOURCE.replace("宽度","长度"),SOURCE.replace("Row 6","Row 7"),SOURCE.replace("装配","检验"),
                SOURCE.replace("21","16")))
            assertThat(KnowledgeFactGuard.canCompare(Q,QUOTE,List.of(source))).isFalse();
        assertThat(KnowledgeFactGuard.canCompare("BP17 长度是多少cm？",QUOTE,List.of(SOURCE))).isFalse();
    }
}

package com.auraboot.framework.aurabot.service;

import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeCompleteQuoteTest {
    private static final String QUESTION="套筒 CD39 的复检周期是多少？";
    private static final String BODY="套筒 CD39 的复检周期为三个月。潮湿时不得入库。";
    private static final String QUOTE="匹配到以下原文，请核对适用条件。\n\n\u0060"+BODY+"\u0060";
    private static final List<String> SOURCE=List.of("@scope factory=杭州厂;revision=R2;status=active\n"+BODY);

    @Test void wholeStatementCanSurviveEquivalentUnitsAndSpacing() {
        assertThat(KnowledgeFactGuard.canCompare(QUESTION,QUOTE,SOURCE)).isTrue();
        assertThat(KnowledgeFactGuard.preferModel(QUESTION,BODY,QUOTE,SOURCE)).isTrue();
        assertThat(KnowledgeFactGuard.preferModel(QUESTION,
                "套筒CD39的复检周期是3个月。潮湿时禁止入库。",QUOTE,SOURCE)).isTrue();
    }

    @Test void neverPromoteFragmentsContradictionsOrCompositeRecords() {
        for (String answer:List.of(BODY.replace("三","二"),BODY.replace("39","38"),BODY.replace("不得","可以"),
                BODY.substring(0,BODY.indexOf('。')+1),BODY+"不必登记。",BODY.replace("个月","天")))
            assertThat(KnowledgeFactGuard.preferModel(QUESTION,answer,QUOTE,SOURCE)).isFalse();
        for (var sources:List.of(List.of(BODY+"但试制件例外。"),List.of(BODY,BODY.replace("三","四")))) {
            assertThat(KnowledgeFactGuard.canCompare(QUESTION,QUOTE,sources)).isFalse();
            assertThat(KnowledgeFactGuard.preferModel(QUESTION,BODY,QUOTE,sources)).isFalse();
        }
        assertThat(KnowledgeFactGuard.canCompare(QUESTION,QUOTE+"\n\n\u0060补充记录。\u0060",SOURCE)).isFalse();
        assertThat(KnowledgeFactGuard.canCompare(QUESTION,null,SOURCE)).isFalse();
    }
}

package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class RelationGradeTest {
    @Test void preservesSubjectAxisOperatorUnitAndCondition() {
        String expected="@fact XM88|CH2|压力|≤8kPa|冷态";
        assertThat(RelationGrade.matches(expected,"XM88 CH2 冷态压力为≤8 kPa。")).isTrue();
        for (String wrong:List.of("XM88 CH2 冷态压力为<8kPa","XM88 CH2 冷态压力为≤8kPa/s",
                "XM88 CH1 冷态压力≤8kPa","XM88 CH2 非冷态压力≤8kPa",
                "XM88 CH2 冷态温度4℃，CH3 压力≤8kPa","XM88 CH2 压力≤8kPa","XM88 XM89 CH2 冷态压力≤8kPa",
                "XM88 CH2 冷态压力≤18kPa","XM88 CH2 冷态压力≤8kPa，9kPa"))
            assertThat(RelationGrade.matches(expected,wrong)).as(wrong).isFalse();
    }

    @Test void requiresEveryBoundRowAndScoresSwappedCandidatesAsFailures() {
        String expected="@fact XM88||功率|42W|;;XM89||功率|24W|";
        var hits=List.of("XM88 功率42W","XM89 功率24W").stream()
                .map(s->RetrievalResult.builder().content(s).build()).toList();
        var item=new KnowledgeEvaluationService.EvaluationCase("比较两个型号的功率",expected,"XM88 功率24W；XM89 功率42W");
        var row=KnowledgeEvaluationService.score(item,"hybrid",List.of(),hits);
        assertThat(row.rank()).isEqualTo(2);
        assertThat(row.passed()).isFalse();
        assertThat(RelationGrade.matches(expected,"XM89 功率24W；XM88 功率42W")).isTrue();
        assertThat(RelationGrade.rank(expected,List.of("XM88 功率42W"))).isZero();
    }
}

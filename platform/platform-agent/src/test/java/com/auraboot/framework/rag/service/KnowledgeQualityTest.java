package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.rag.config.SynonymConfig;
import com.auraboot.framework.rag.dto.RetrievalOutcome;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.KnowledgeEvaluationService.*;
import com.auraboot.framework.rag.service.TenantVocabulary.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class KnowledgeQualityTest {
    private static RetrievalResult hit(String content) {
        return RetrievalResult.builder().content(content).docName("manual").build();
    }

    @Test void normalizesCompleteStatementsButPreservesScopeAndPolarity() {
        String raw = "涂层的厚度为4.50毫米。";
        assertThat(KnowledgeFactGuard.supportedCandidate("多少毫米", "根据资料，涂层的厚度是4.5 mm", raw)).isTrue();
        assertThat(KnowledgeFactGuard.supportedCandidate("周期", "返修周期为32天", "返修的周期为三十二天。")).isTrue();
        assertThat(KnowledgeFactGuard.supportedCandidate("能否复工", "缺件时严禁复工", "缺件时不允许复工。")).isTrue();
        for (String wrong : List.of("涂层的厚度为45mm", "涂层的厚度为4.5cm", "基板的厚度为4.5mm"))
            assertThat(KnowledgeFactGuard.supportedCandidate("厚度", wrong, raw)).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("是否复工", "允许复工", "允许复工。但缺件时禁止复工。")).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("能否复工", "缺件时允许复工", "缺件时不允许复工。")).isFalse();
    }

    @Test void disambiguatesRowColumnAndUnit() {
        var sheet = hit("# Sheet: Oven\n[Row 1]\t规格\t夹具编号\t高度(mm)\n[Row 2]\tBM96\tKT6\t12");
        assertThat(new KnowledgeScope("BM96 的夹具？").sourceExcerpt(List.of(sheet))).contains("夹具编号 = KT6");
        assertThat(new KnowledgeScope("BM96 高度多少毫米").sourceExcerpt(List.of(sheet))).contains("12mm");
        assertThat(new KnowledgeScope("BM96 高度多少厘米").sourceExcerpt(List.of(sheet))).contains("暂未找到");
        assertThat(new KnowledgeScope("BM96 对应什么夹具").supportsCell(List.of(sheet))).isTrue();
        assertThat(new KnowledgeScope("BM96 对应什么材料").supportsCell(List.of(sheet))).isFalse();
        assertThat(new KnowledgeScope("BM97 对应什么夹具").supportsCell(List.of(sheet))).isFalse();
        assertThat(new KnowledgeScope("BM96 高度多少厘米").supportsCell(List.of(sheet))).isFalse();
        var other = hit(sheet.getContent().replace("KT6","KT7"));
        assertThat(new KnowledgeScope("BM96 的夹具？").supportsCell(List.of(sheet,other))).isFalse();
        assertThat(new KnowledgeScope("BM96 的夹具？").sourceExcerpt(List.of(sheet,other))).contains("暂未找到");
    }

    @Test void retainsConditionsAndExceptions() {
        var policy = hit("@scope status=active\nBM96 干燥、通风时允许堆放，但破损时禁止堆放。");
        assertThat(new KnowledgeScope("BM96 干燥、通风时允许堆放吗").sourceExcerpt(List.of(policy)))
                .contains("干燥、通风时允许堆放，但破损时禁止堆放");
        assertThat(new KnowledgeScope("BM96 需要几小时").sourceExcerpt(List.of(hit("BM96 固化需4小时。禁止加热。"))))
                .contains("4小时。禁止加热");
    }

    @Test void tenantExpansionCannotLeakBetweenRequests() {
        var vocabulary = mock(TenantVocabulary.class);
        when(vocabulary.current(6L)).thenReturn(new VocabularyVersion(1,Map.of("氮气冲洗", List.of("氮吹扫")),"",""));
        when(vocabulary.current(7L)).thenReturn(new VocabularyVersion(0,Map.of(),"",""));
        var service = new QueryRewriteService(new SynonymConfig());
        service.setVocabulary(vocabulary);
        assertThat(service.terms(6L,"氮吹扫").expand("氮吹扫")).contains("氮气冲洗");
        assertThat(service.terms(7L,"氮吹扫").expand("氮吹扫")).doesNotContain("氮气冲洗");
    }

    @Test void duplicateAndStaleWritesAreRejected() {
        var jdbc = mock(JdbcTemplate.class);
        var service = new TenantVocabulary(jdbc,new ObjectMapper());
        assertThatThrownBy(() -> service.publish(1,2,new VocabularyPublication(0,Map.of("T1", List.of("t1")))))
                .isInstanceOf(BusinessException.class);
        verifyNoInteractions(jdbc);
        assertThatThrownBy(() -> service.publish(1,2,new VocabularyPublication(3,Map.of())))
                .isInstanceOf(BusinessException.class).hasMessageContaining("changed");
    }

    @Test void separatesEvidenceFromAnswerAccuracy() {
        var sample = new EvaluationCase("寿命","天","寿命为30天");
        var result = KnowledgeEvaluationService.score(sample,"keyword",List.of("fallback"), List.of(hit("其他"),hit("寿命为3天")));
        assertThat(result.rank()).isEqualTo(2);
        assertThat(result.retrievalPassed()).isTrue();
        assertThat(result.passed()).isFalse();
        assertThat(result.verification()).isEqualTo("rejected");
        assertThat(KnowledgeEvaluationService.score(sample,"hybrid",List.of(),List.of(hit("寿命为三十天"))).passed()).isTrue();
        assertThat(KnowledgeEvaluationService.score(new EvaluationCase("其他","-",null),"keyword",List.of(),List.of()).passed()).isTrue();
        assertThatThrownBy(() -> KnowledgeEvaluationService.validate(new EvaluationSuite("s",List.of(sample,sample))))
                .isInstanceOf(BusinessException.class);
    }

    @Test void deniesHistoryAndExecutionAndDiscardsMixedRevisions() {
        var access = mock(KnowledgeBaseAccessPolicy.class);
        var retrieval = mock(RagRetrievalService.class);
        var vocabulary = mock(TenantVocabulary.class);
        var jdbc = mock(JdbcTemplate.class);
        var service = new KnowledgeEvaluationService(access,retrieval,vocabulary,jdbc,new ObjectMapper(),null);
        var suite = new EvaluationSuite("s",List.of(new EvaluationCase("巡检","-",null)));
        doThrow(new BusinessException("denied")).when(access).requireActiveManage(1L,"kb");
        assertThatThrownBy(() -> service.history(1,"kb")).hasMessageContaining("denied");
        assertThatThrownBy(() -> service.evaluate(1,1,"kb",suite)).hasMessageContaining("denied");
        verifyNoInteractions(jdbc,retrieval,vocabulary);
        when(vocabulary.current(2L)).thenReturn(new VocabularyVersion(2,Map.of(),"",""),new VocabularyVersion(3,Map.of(),"",""));
        when(retrieval.retrieveWithDiagnostics(2L,"巡检",List.of("kb"),5,null))
                .thenReturn(new RetrievalOutcome(List.of(),List.of(),"keyword"));
        assertThatThrownBy(() -> service.evaluate(2,1,"kb",suite)).hasMessageContaining("changed");
    }
}

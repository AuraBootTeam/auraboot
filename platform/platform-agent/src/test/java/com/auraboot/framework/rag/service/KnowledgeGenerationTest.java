package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeEvaluationModel;
import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.rag.dto.RetrievalOutcome;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.KnowledgeEvaluationService.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class KnowledgeGenerationTest {
    private final KnowledgeBaseAccessPolicy access = mock(KnowledgeBaseAccessPolicy.class);
    private final RagRetrievalService retrieval = mock(RagRetrievalService.class);
    private final TenantVocabulary vocab = mock(TenantVocabulary.class);
    private final KnowledgeEvaluationModel model = mock(KnowledgeEvaluationModel.class);
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final KnowledgeEvaluationService service =
            new KnowledgeEvaluationService(access,retrieval,vocab,jdbc,new ObjectMapper(),model);
    private final String q="BZ19 需静置几小时";
    private final String raw="BZ19 静置时长为3小时。";
    private final List<RetrievalResult> hits = List.of(RetrievalResult.builder().content(raw).build());
    private final EvaluationSuite suite=new EvaluationSuite("quality",List.of(new EvaluationCase(q,"3小时","")),true);

    @Test void distinguishesActiveIndexMissFromRankingAndUnavailableCheck() {
        var item=new EvaluationCase("XY34 CH2 输出电压","20V","");
        var row=KnowledgeEvaluationService.score(item,"keyword",List.of("existing"),hits);
        when(jdbc.queryForObject(contains("active_index_release_pid"),eq(Boolean.class),eq(1L),eq("kb"),eq("20V")))
                .thenReturn(true,false).thenThrow(new org.springframework.dao.DataAccessResourceFailureException("private"));
        var indexed=service.diagnose(1L,"kb",row,hits);
        var absent=service.diagnose(1L,"kb",row,hits);
        var unknown=service.diagnose(1L,"kb",row,hits);
        assertThat(indexed.warnings()).contains("existing").anyMatch(s->s.contains("CH2·输出电压"));
        assertThat(Set.of(indexed.warnings(),absent.warnings(),unknown.warnings())).hasSize(3);
        assertThat(unknown.warnings().toString()).doesNotContain("private");
        assertThat(indexed.passed()).isFalse();
    }

    private String prepare() {
        when(vocab.current(1L)).thenReturn(new TenantVocabulary.VocabularyVersion(4,Map.of(),"",""));
        when(retrieval.retrieveWithDiagnostics(1L,q,List.of("kb"),5,null))
            .thenReturn(new RetrievalOutcome(hits,List.of(),"hybrid"));
        var scope = new KnowledgeScope(q);
        when(retrieval.scope(1L,q)).thenReturn(scope);
        return scope.sourceExcerpt(hits);
    }

    @Test void separatesIncorrectModelFromValidExcerptAndPersistsBoth() throws Exception {
        String excerpt = prepare();
        when(model.generate(1L,"kb",q,hits,excerpt)).thenReturn(new KnowledgeEvaluationModel.Output(
                "example","BZ19 静置时长为4小时。",excerpt,List.of(raw)));
        var report = service.evaluate(1,2,"kb",suite);
        var detail = report.rows().getFirst().generation();
        assertThat(detail.modelPassed()).isFalse();
        assertThat(detail.excerptPassed()).isTrue();
        assertThat(detail.deliveredPassed()).isTrue();
        assertThat(report.passed()).isEqualTo(1);
        var json=new ObjectMapper();
        assertThat(json.readValue(json.writeValueAsString(report),EvaluationRun.class)).isEqualTo(report);
    }

    @Test void modelFailureDoesNotBecomeAPassOrExposeSecrets() throws Exception {
        String excerpt=prepare();
        when(model.generate(1L,"kb",q,hits,excerpt)).thenThrow(new Exception("private provider detail"));
        assertThatThrownBy(() -> service.evaluate(1,2,"kb",suite)).isInstanceOf(BusinessException.class)
                .hasMessageNotContaining("private provider detail");
        verify(jdbc,never()).update(anyString(),any(Object[].class));
    }

    @Test void refusesMixedAndOversizedBatchesBeforeCallingModel() {
        assertThatThrownBy(() -> service.evaluate(1,2,"kb",new EvaluationSuite("s",
                List.of(new EvaluationCase(q,"3小时",raw)),true))).isInstanceOf(BusinessException.class);
        assertThatThrownBy(() -> service.evaluate(1,2,"kb",new EvaluationSuite("s",
                Collections.nCopies(6,suite.cases().getFirst()),true))).isInstanceOf(BusinessException.class);
        verifyNoInteractions(model,retrieval);
    }

    @Test void completeParagraphIncludesBothDependencies() {
        var evidence="前置条件：双人核实。\n\nBP17 允许卸料。\n\n但若回流阀异常，不得卸料。\n\n另见附录。";
        var excerpt=new KnowledgeScope("BP17 允许卸料吗").sourceExcerpt(
                List.of(RetrievalResult.builder().content(evidence).build()));
        assertThat(excerpt).contains("双人核实","不得卸料").doesNotContain("另见附录");
        assertThat(KnowledgeFactGuard.supportedCandidate("能否卸料","BP17 允许卸料。",evidence)).isFalse();
    }

    @Test void rejectsChangedQuantifierAndDisjunction() {
        assertThat(KnowledgeFactGuard.supportedCandidate("几小时","需固化四个小时","固化时长为4小时。")).isTrue();
        assertThat(KnowledgeFactGuard.supportedCandidate("周期","固化时长为4小时","固化时长至少4小时。")).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("数量","抽取至少3件","抽取不低于三件。")).isTrue();
        assertThat(KnowledgeFactGuard.supportedCandidate("数量","抽取至多3件","抽取不低于三件。")).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("能否安装","锁紧或断电后允许安装","锁紧且断电后允许安装")).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("可以通电吗","复核完成前不得通电","未完成复核时禁止通电。")).isTrue();
    }

    @Test void unsupportedGenerationsMayOnlyReturnAnUnambiguousVerbatimBlock() {
        String question = "粉末涂层的耐磨测试采用多少次往返摩擦？";
        String answer = "基于手册，粉末涂层耐磨测试采用往返摩擦250次。";
        String block = "粉末涂层的耐磨测试采用往返摩擦250次。";
        String source = "检验记录。\n\n"+block+"\n\n但试制件须复核。";
        var result = KnowledgeFactGuard.deliver(question,answer,List.of(source));
        assertThat(result.route()).isEqualTo("recovered");
        assertThat(result.text()).contains(block,"须复核").doesNotContain("基于手册");
        assertThat(KnowledgeFactGuard.deliver(question,answer.replace("250","251"),List.of(source)).route()).isEqualTo("blocked");
        assertThat(KnowledgeFactGuard.deliver(question,answer,List.of(source,source.replace("试制件","返修件"))).route())
                .isEqualTo("blocked");
        assertThat(KnowledgeFactGuard.deliver(question,"暂未找到可用的粉末涂层耐磨测试依据",List.of(source)).route())
                .isEqualTo("blocked");
    }

    @Test void separateClaimsPreserveSubjectBindingsAndConditions() {
        var source = "左缸压力为2MPa。右缸压力为3MPa。";
        assertThat(KnowledgeFactGuard.supportedCandidate("压力","右缸压力：3MPa；左缸压力：2MPa",source)).isTrue();
        assertThat(KnowledgeFactGuard.supportedCandidate("压力","右缸压力：2MPa；左缸压力：3MPa",source)).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("压力","右缸压力：3MPa；左缸压力：2MPa",
                source+"仅适用于冷机。")).isFalse();
        assertThat(KnowledgeFactGuard.supportedCandidate("压力","右缸压力：3MPa；左缸压力：2MPa",
                source+"左缸压力为4MPa。")).isFalse();
    }

    @Test void technicalListsUseEvidenceAndNeverReleaseUnsupportedClaims() {
        String source="扩展槽说明。\n\n控制器扩展槽支持以下驱动器型号：ZX51、ZX62、ZX71。";
        String question="控制器扩展槽支持哪些驱动器型号？";
        String answer="控制器扩展槽支持驱动器型号如下：\n1. ZX51\n2. ZX62\n3. ZX71";
        assertThat(PassageAlignment.locate(question,answer,List.of(source))).isPresent();
        assertThat(PassageAlignment.locate(question,answer+"、ZX81",List.of(source))).isEmpty();
    }

    @Test void judgmentRequiresVerbatimEvidenceAndDoesNotOverrideTheScore() throws Exception {
        var json = new ObjectMapper();
        var data = json.writeValueAsString(Map.of("verdict","supported","reason","Evidence matches","citation","三天"));
        assertThat(EvaluationJudgment.parse(json,"model",data,List.of("五天")).verdict()).isEqualTo("unavailable");
        assertThat(EvaluationJudgment.parse(json,"model",data,List.of("有效期为三天")).verdict()).isEqualTo("supported");
        String excerpt=prepare();
        when(model.generate(1L,"kb",q,hits,excerpt)).thenReturn(new KnowledgeEvaluationModel.Output(
                "local","错误结论",null,List.of(raw)));
        when(model.judge(eq(1L),anyString())).thenReturn(new KnowledgeEvaluationModel.JudgmentOutput("local",
                data.replace("三天","3小时")));
        var result=service.evaluate(1,2,"kb",new EvaluationSuite("test",suite.cases(),true,true));
        var score=result.rows().getFirst().generation();
        assertThat(score.judgment().verdict()).isEqualTo("supported");
        assertThat(score.modelPassed()).isFalse();
        assertThat(result.passed()).isZero();
        verify(model).judge(eq(1L),argThat(s -> s.contains("错误结论") && !s.contains("expected")));
    }

    @Test void judgesRequireExplicitGenerationAndReviewsRequireManagement() {
        assertThatThrownBy(() -> KnowledgeEvaluationService.validate(new EvaluationSuite("test",suite.cases(),false,true)))
                .isInstanceOf(BusinessException.class);
        var id=UUID.randomUUID();
        doThrow(new BusinessException("denied")).when(access).requireActiveManage(2L,"kb");
        var note=new EvaluationReviewRequest(0,0,true,"verified");
        assertThatThrownBy(() -> service.review(2,1,"kb",id,note)).hasMessageContaining("denied");
        assertThatThrownBy(() -> service.review(1,1,"kb",id,new EvaluationReviewRequest(0,0,false,"  ")))
                .isInstanceOf(BusinessException.class);
        verifyNoInteractions(jdbc,model);
        assertThatThrownBy(() -> service.review(1,1,"kb",id,note)).hasMessageContaining("conflict");
    }
}

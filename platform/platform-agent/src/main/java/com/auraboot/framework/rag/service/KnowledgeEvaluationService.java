package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.aurabot.service.KnowledgeEvaluationModel;
import com.auraboot.framework.rag.dto.RetrievalOutcome;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.*;

/** Retrieval and supplied-answer regression. Never treats an unexecuted model as a passing generation. */
@Service
@RequiredArgsConstructor
public class KnowledgeEvaluationService {
    private final KnowledgeBaseAccessPolicy access;
    private final RagRetrievalService retrieval;
    private final TenantVocabulary vocabulary;
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final KnowledgeEvaluationModel model;

    public record EvaluationCase(String question, String expected, String candidate) {}
    public record EvaluationSuite(String name, List<EvaluationCase> cases, Boolean generate, Boolean judge) {
        public EvaluationSuite(String name, List<EvaluationCase> cases, Boolean generate) { this(name,cases,generate,false); }
        public EvaluationSuite(String name, List<EvaluationCase> cases) { this(name,cases,false); }
    }
    public record GenerationScore(String model, String raw, boolean modelPassed, String excerpt,
                                  Boolean excerptPassed, String delivered, String route, boolean deliveredPassed,
                                  String explanation, EvaluationJudgment judgment) {}
    public record EvaluationReviewRequest(int row, int expectedCount, Boolean passed, String note) {}
    public record EvaluationReview(int row, boolean passed, String note, String reviewer, String time) {}
    public record EvaluationRow(EvaluationCase input, String path, List<String> warnings, List<String> documents,
                                int rank, boolean retrievalPassed, String verification, boolean passed, GenerationScore generation) {}
    public record EvaluationRun(String id, String name, String time, String author, int revision,
                                String release, int passed, List<EvaluationRow> rows, List<EvaluationReview> reviews) {}

    public List<EvaluationRun> history(long tenant, String kb) {
        access.requireActiveManage(tenant, kb);
        return jdbc.query("""
                select report::text from ab_rag_evaluation where tenant_id=? and kb_pid=?
                order by created_at desc limit 20
                """, (rs,n) -> {
            try {
                return json.readValue(rs.getString(1), EvaluationRun.class);
            } catch (JsonProcessingException e) {
                throw new IllegalStateException("Invalid evaluation record", e);
            }
        },tenant,kb);
    }

    private String release(long tenant, String kb) {
        return jdbc.queryForObject("""
                select coalesce(active_index_release_pid,'') from ab_knowledge_base
                where tenant_id=? and pid=? and status='active' and deleted_flag=false
                """,String.class,tenant,kb);
    }

    public EvaluationRun evaluate(long tenant, long user, String kb, EvaluationSuite suite) {
        access.requireActiveManage(tenant,kb);
        validate(suite);
        String release = release(tenant,kb);
        int revision = vocabulary.current(tenant).revision();
        List<EvaluationRow> rows = new ArrayList<>();
        for (var item : suite.cases()) {
            var found = retrieval.retrieveWithDiagnostics(tenant,item.question().strip(),List.of(kb),5,null);
            if (!Set.of("keyword","hybrid").contains(found.getPath()))
                throw new BusinessException("Retrieval unavailable");
            var base = score(item,found.getPath(),found.getWarnings(),found.getResults());
            var evaluated = Boolean.TRUE.equals(suite.generate())
                    ? generate(tenant,kb,found,base,Boolean.TRUE.equals(suite.judge())) : base;
            rows.add(diagnose(tenant,kb,evaluated,found.getResults()));
        }
        access.requireActiveManage(tenant,kb);
        if (!Objects.equals(release,release(tenant,kb)) || revision != vocabulary.current(tenant).revision())
            throw new BusinessException("Vocabulary or release changed during evaluation. Retry.");
        UUID id = UUID.randomUUID();
        var report = new EvaluationRun(id.toString(),suite.name().strip(),Instant.now().toString(),Long.toString(user),
                revision,release,(int)rows.stream().filter(EvaluationRow::passed).count(),List.copyOf(rows),List.of());
        try {
            jdbc.update("""
                    insert into ab_rag_evaluation(tenant_id,kb_pid,run_pid,created_by,report)
                    values (?,?,?,?,?::jsonb)
                    """,tenant,kb,id,user,json.writeValueAsString(report));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Cannot store evaluation",e);
        }
        return report;
    }

    static void validate(EvaluationSuite suite) {
        if (suite == null || suite.name()==null || suite.name().isBlank() || suite.name().length()>80
                || suite.cases()==null || suite.cases().isEmpty() || suite.cases().size()>20)
            throw new BusinessException("Provide a suite name and 1–20 queries.");
        boolean generate = Boolean.TRUE.equals(suite.generate());
        if (!generate && Boolean.TRUE.equals(suite.judge())) throw new BusinessException("Generate before judging.");
        if (generate && suite.cases().size() > 5) throw new BusinessException("Use at most five model calls per run.");
        var names = new HashSet<String>();
        for (var item:suite.cases()) {
            if (item==null || item.question()==null || item.question().isBlank() || item.question().length()>512
                    || !names.add(item.question().strip()) || item.expected()==null || item.expected().isBlank()
                    || (RelationGrade.enabled(item.expected().strip()) && !RelationGrade.valid(item.expected().strip()))
                    || item.expected().length()>256 || (item.candidate()!=null && (item.candidate().length()>1000 || (generate && !item.candidate().isBlank()))))
                throw new BusinessException("Invalid or duplicate evaluation query.");
        }
    }

    EvaluationRow diagnose(long tenant,String kb,EvaluationRow row,List<RetrievalResult> hits) {
        boolean zh="zh".equals(org.springframework.context.i18n.LocaleContextHolder.getLocale().getLanguage());
        List<String> notes=new ArrayList<>(row.warnings());
        String expected=row.input().expected().strip();
        if (!row.retrievalPassed()) {
            if ("-".equals(expected)) notes.add(zh ? "预期无证据，但检索有返回" : "Unexpected retrieval for abstention");
            else if (RelationGrade.enabled(expected))
                notes.add(zh ? "召回证据缺少完整的主体、字段、数值或适用条件" : "Incomplete subject, field, value or condition binding");
            else {
                Boolean indexed=null;
                try {
                    indexed=jdbc.queryForObject("""
                            select exists (select 1 from ab_kb_chunk c
                            join ab_knowledge_base k on k.tenant_id=c.tenant_id and k.pid=c.kb_id
                              and k.active_index_release_pid=c.index_release_pid
                            join ab_kb_document d on d.tenant_id=c.tenant_id and d.kb_id=c.kb_id and d.pid=c.doc_id
                            where c.tenant_id=? and c.kb_id=? and coalesce(d.deleted_flag,false)=false
                              and strpos(c.content,?)>0)
                            """,Boolean.class,tenant,kb,expected);
                } catch (org.springframework.dao.DataAccessException ignored) {
                    // A failed diagnostic must never imply missing evidence.
                }
                if (indexed==null) notes.add(zh ? "无法确认索引覆盖" : "Index coverage unknown");
                else if (indexed) notes.add(zh ? "当前索引含预期片段，前五条未命中" : "Expected fragment indexed but outside top five");
                else notes.add(zh ? "当前索引无完整预期片段，请检查版本、解析、切块和标注"
                        : "No exact fragment in active index. Check release, parsing, chunks and labels");
            }
        } else if (row.generation()!=null && !row.generation().modelPassed())
            notes.add(zh ? "模型独立回答未通过" : "Independent model answer failed");
        else if ("rejected".equals(row.verification()))
            notes.add(zh ? "候选答案未通过校验" : "Candidate failed verification");
        if (row.generation()!=null && Boolean.FALSE.equals(row.generation().excerptPassed()))
            notes.add(zh ? "引文未通过校验" : "Excerpt failed verification");
        if (!row.passed() && !"-".equals(expected)) {
            String question=row.input().question();
            for (String field:ParameterAxis.requested(question)) {
                if (hits.stream().map(RetrievalResult::getContent)
                        .noneMatch(t -> t.replace(" ","").toUpperCase(Locale.ROOT).contains(field)))
                    notes.add((zh ? "召回片段缺少完整字段 " : "Missing literal field in hits ")+field);
            }
        }
        return new EvaluationRow(row.input(),row.path(),List.copyOf(notes),row.documents(),row.rank(),
                row.retrievalPassed(),row.verification(),row.passed(),row.generation());
    }

    private EvaluationRow generate(long tenant, String kb, RetrievalOutcome found, EvaluationRow row, boolean judge) {
        var question = row.input().question().strip();
        var hits = found.getResults();
        var scope = retrieval.scope(tenant,question);
        String excerpt = scope.sourceExcerpt(hits);
        KnowledgeEvaluationModel.Output output;
        try {
            output = model.generate(tenant,kb,question,hits,excerpt);
        } catch (Exception error) {
            // Provider exceptions may contain credentials. Fail the run without saving a partial score.
            throw new BusinessException("Generation unavailable. Check tenant provider and model configuration.");
        }
        boolean refusal = "-".equals(row.input().expected().strip());
        String expected = row.input().expected().strip();
        String direct = output.direct();
        boolean quoted = direct != null && direct.contains("匹配到以下原文");
        boolean rawPass = row.retrievalPassed() && (refusal
                ? output.answer().matches("(?is)^(?:抱歉[，, ]*)?(?:未找到|没有找到|暂未找到|暂无|没有|无法提供|no (?:applicable )?(?:knowledge|information|evidence))[^。！？.!?，,；;0-9]{0,60}[。.!]?$")
                : output.evidence().stream().anyMatch(text -> text.contains(expected)
                    && KnowledgeFactGuard.containsFact(output.answer(),expected)
                    && KnowledgeFactGuard.supportedCandidate(question,output.answer(),text)));
        boolean relation=RelationGrade.enabled(expected);
        if (relation) rawPass=row.retrievalPassed() && RelationGrade.matches(expected,output.answer());
        var delivery = KnowledgeFactGuard.deliver(question,output.answer(),output.evidence());
        boolean preferred=KnowledgeFactGuard.preferModel(question,output.answer(),direct,output.evidence());
        if (preferred) {
            delivery=new KnowledgeFactGuard.Delivery(output.answer(),"model");
            if (!relation) rawPass=row.retrievalPassed() && !refusal && KnowledgeFactGuard.containsFact(output.answer(),expected);
        }
        boolean recovered = direct == null && "recovered".equals(delivery.route());
        if (recovered) {
            direct = delivery.text();
            quoted = true;
        }
        Boolean quotePass = quoted ? Boolean.valueOf(!refusal && row.retrievalPassed() && (relation ? RelationGrade.matches(expected,direct) : direct.contains(expected))
                && !direct.contains("单位与原文不一致")) : null;
        boolean passed = preferred ? rawPass : direct == null ? rawPass && "model".equals(delivery.route())
                : quoted ? Boolean.TRUE.equals(quotePass) : refusal && row.retrievalPassed();
        String route = preferred ? "model" : direct == null ? delivery.route() : recovered ? "recovered" : quoted ? "excerpt" : "decline";
        String reason = !row.retrievalPassed() ? "retrieval_miss" : rawPass ? "supported"
                : refusal ? "expected_abstention" : !KnowledgeFactGuard.containsFact(output.answer(),expected)
                ? "missing_reference" : "unverified_claims";
        EvaluationJudgment judgment = judge ? judgment(tenant,question,output,output.answer()) : null;
        var detail = new GenerationScore(output.model(),output.answer(),rawPass,quoted ? direct : null,
                quotePass,preferred || direct == null ? delivery.text() : direct,route,passed,reason,judgment);
        List<String> notes=new ArrayList<>(row.warnings());
        if (judgment!=null && !judgment.model().isBlank())
            notes.add("judge.independent="+!judgment.model().equalsIgnoreCase(output.model()));
        if (relation) {
            if (judge) {
                String delivered=preferred || direct==null ? delivery.text() : direct;
                var finalJudge=output.answer().equals(delivered) ? judgment : judgment(tenant,question,output,delivered);
                notes.add("judge.delivered="+finalJudge.verdict());
                if (!finalJudge.model().isBlank())
                    notes.add("judge.delivered.independent="+!finalJudge.model().equalsIgnoreCase(output.model()));
            }
            notes.add("semantic.raw="+SemanticFactScore.matches(expected,output.answer()));
            notes.add("semantic.delivered="+SemanticFactScore.matches(expected,preferred || direct==null ? delivery.text() : direct));
        }
        return new EvaluationRow(row.input(),row.path(),List.copyOf(notes),row.documents(),row.rank(),
                row.retrievalPassed(),rawPass ? "accepted" : "rejected",passed,detail);
    }

    private EvaluationJudgment judgment(long tenant, String question, KnowledgeEvaluationModel.Output output, String answer) {
        try {
            var data = json.writeValueAsString(Map.of("question",question,
                    "answer",answer,"sources",output.evidence()));
            var result = model.judge(tenant,data);
            return EvaluationJudgment.parse(json,result.model(),result.response(),output.evidence());
        } catch (Exception failure) {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
            // Never expose provider exceptions or promote an unverified answer on a judge failure.
            return EvaluationJudgment.unavailable();
        }
    }

    public EvaluationRun review(long tenant, long user, String kb, UUID runId, EvaluationReviewRequest request) {
        access.requireActiveManage(tenant,kb);
        if (request==null || request.passed()==null || request.note()==null || request.note().isBlank()
                || request.note().length()>500 || request.row()<0 || request.expectedCount()<0)
            throw new BusinessException("Invalid review.");
        var review = new EvaluationReview(request.row(),request.passed(),request.note().strip(),
                Long.toString(user),Instant.now().toString());
        try {
            // Compare-and-append keeps previous reviews and the original automated scores immutable.
            var reports = jdbc.query("""
                    update ab_rag_evaluation
                    set report=jsonb_set(report,'{reviews}',
                        coalesce(nullif(report->'reviews','null'::jsonb),'[]'::jsonb) || ?::jsonb)
                    where tenant_id=? and kb_pid=? and run_pid=? and jsonb_array_length(report->'rows')>?
                    and jsonb_array_length(coalesce(nullif(report->'reviews','null'::jsonb),'[]'::jsonb))=?
                    returning report::text
                    """,(rs,n) -> rs.getString(1),json.writeValueAsString(List.of(review)),tenant,kb,runId,
                    request.row(),request.expectedCount());
            if (reports.size()!=1) throw new BusinessException("Review conflict. Reload the report.");
            return json.readValue(reports.getFirst(),EvaluationRun.class);
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("Invalid review data",failure);
        }
    }

    static EvaluationRow score(EvaluationCase item, String path, List<String> warnings, List<RetrievalResult> hits) {
        var texts=hits.stream().map(RetrievalResult::getContent).toList();
        int rank=0;
        String expected=item.expected().strip();
        for (int i=0;i<texts.size();i++) {
            if (texts.get(i).contains(expected)) { rank=i+1; break; }
        }
        if (RelationGrade.enabled(expected)) rank=RelationGrade.rank(expected,texts);
        boolean retrievalPassed="-".equals(expected) ? hits.isEmpty() : rank>0;
        String verification="not_requested";
        if (item.candidate()!=null && !item.candidate().isBlank()) {
            boolean ok=!"-".equals(expected) && rank>0 && KnowledgeFactGuard.containsFact(item.candidate(),expected)
                    && KnowledgeFactGuard.supportedCandidate(item.question(),item.candidate(),texts.get(rank-1));
            if (RelationGrade.enabled(expected)) ok=rank>0 && RelationGrade.matches(expected,item.candidate());
            verification=ok?"accepted":"rejected";
        }
        var docs=hits.stream().map(h -> h.getDocName()+" #"+h.getChunkIndex()).toList();
        return new EvaluationRow(item,path,warnings,docs,rank,retrievalPassed,verification,
                retrievalPassed && !"rejected".equals(verification),null);
    }
}

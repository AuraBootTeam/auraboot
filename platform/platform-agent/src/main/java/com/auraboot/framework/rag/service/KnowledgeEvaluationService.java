package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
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

    public record EvaluationCase(String question, String expected, String candidate) {}
    public record EvaluationSuite(String name, List<EvaluationCase> cases) {}
    public record EvaluationRow(EvaluationCase input, String path, List<String> warnings, List<String> documents,
                                int rank, boolean retrievalPassed, String verification, boolean passed) {}
    public record EvaluationRun(String id, String name, String time, String author, int revision,
                                String release, int passed, List<EvaluationRow> rows) {}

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
            rows.add(score(item,found.getPath(),found.getWarnings(),found.getResults()));
        }
        access.requireActiveManage(tenant,kb);
        if (!Objects.equals(release,release(tenant,kb)) || revision != vocabulary.current(tenant).revision())
            throw new BusinessException("Vocabulary or release changed during evaluation. Retry.");
        UUID id = UUID.randomUUID();
        var report = new EvaluationRun(id.toString(),suite.name().strip(),Instant.now().toString(),Long.toString(user),
                revision,release,(int)rows.stream().filter(EvaluationRow::passed).count(),List.copyOf(rows));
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
        var names = new HashSet<String>();
        for (var item:suite.cases()) {
            if (item==null || item.question()==null || item.question().isBlank() || item.question().length()>512
                    || !names.add(item.question().strip()) || item.expected()==null || item.expected().isBlank()
                    || item.expected().length()>256 || (item.candidate()!=null && item.candidate().length()>1000))
                throw new BusinessException("Invalid or duplicate evaluation query.");
        }
    }

    static EvaluationRow score(EvaluationCase item, String path, List<String> warnings, List<RetrievalResult> hits) {
        var texts=hits.stream().map(RetrievalResult::getContent).toList();
        int rank=0;
        String expected=item.expected().strip();
        for (int i=0;i<texts.size();i++) {
            if (texts.get(i).contains(expected)) { rank=i+1; break; }
        }
        boolean retrievalPassed="-".equals(expected) ? hits.isEmpty() : rank>0;
        String verification="not_requested";
        if (item.candidate()!=null && !item.candidate().isBlank()) {
            boolean ok=!"-".equals(expected) && rank>0 && item.candidate().contains(expected)
                    && KnowledgeFactGuard.supportedCandidate(item.question(),item.candidate(),texts.get(rank-1));
            verification=ok?"accepted":"rejected";
        }
        var docs=hits.stream().map(h -> h.getDocName()+" #"+h.getChunkIndex()).toList();
        return new EvaluationRow(item,path,warnings,docs,rank,retrievalPassed,verification,
                retrievalPassed && !"rejected".equals(verification));
    }
}

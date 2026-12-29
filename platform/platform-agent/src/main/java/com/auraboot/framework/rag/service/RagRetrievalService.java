package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.config.RagRetrievalProperties;
import com.auraboot.framework.rag.dto.RetrievalOutcome;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.entity.KnowledgeBase;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;
import com.auraboot.framework.rag.util.KeywordCoverage;
import com.auraboot.framework.rag.util.VectorUtils;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * RAG retrieval service — hybrid search combining vector similarity and BM25 keyword matching.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class RagRetrievalService {

    private final EmbeddingService embeddingService;
    private final KnowledgeBaseService kbService;
    private final QueryRewriteService queryRewriteService;
    private final JdbcTemplate jdbcTemplate;
    private final RagRetrievalMetrics metrics;
    private final RagRetrievalProperties retrievalProperties;
    private final KnowledgeBaseAccessPolicy accessPolicy;

    private SemanticReranker semanticReranker;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setSemanticReranker(@org.springframework.context.annotation.Lazy SemanticReranker reranker) {
        this.semanticReranker = reranker;
    }

    private static final int DEFAULT_TOP_K = 5;
    private static final double DEFAULT_THRESHOLD = 0.8;
    private static final double DEFAULT_VECTOR_WEIGHT = 0.7;

    /**
     * Retrieve relevant chunks for a query across specified knowledge bases.
     * Tries hybrid search first, falls back to keyword search if embedding fails.
     *
     * @param tenantId  current tenant
     * @param query     user question
     * @param kbPids    knowledge base PIDs to search (null = all active KBs)
     * @param topK      max results (default 5)
     * @param threshold max cosine distance (default 0.8, lower = more similar)
     * @return ranked list of matching chunks with metadata
     */
    public List<RetrievalResult> retrieve(Long tenantId, String query,
                                            List<String> kbPids, Integer topK, Double threshold) {
        return retrieveWithDiagnostics(tenantId, query, kbPids, topK, threshold).getResults();
    }

    /**
     * Same as {@link #retrieve} but also returns user-visible warnings about
     * silently-degraded recall (G8), and records retrieval metrics (G6).
     */
    public RetrievalOutcome retrieveWithDiagnostics(Long tenantId, String query,
                                            List<String> kbPids, Integer topK, Double threshold) {
        List<String> warnings = new ArrayList<>();
        long startedAt = System.currentTimeMillis();
        if (query == null || query.isBlank()) return new RetrievalOutcome(List.of(), warnings, "none");

        // Query expansion for short/domain-specific queries
        QueryRewriteService.QueryRewriteResult rewrite = queryRewriteService.rewrite(query);
        String searchQuery = rewrite.expandedQuery();

        int k = topK != null && topK > 0 ? Math.min(topK, 20) : DEFAULT_TOP_K;
        double dist = threshold != null && threshold > 0 ? threshold : DEFAULT_THRESHOLD;

        // Resolve which KBs to search
        List<String> targetKbs = resolveTargetKbs(tenantId, kbPids);
        if (targetKbs.isEmpty()) {
            log.debug("No active knowledge bases found for tenant {}", tenantId);
            return new RetrievalOutcome(List.of(), warnings, "none");
        }

        // Get embedding provider from the first KB.
        //
        // Cross-provider safety check: if targetKbs span multiple KBs with
        // different embedding providers (e.g. openai 1536-dim + qwen 1024-dim),
        // the query is embedded with only the first KB's provider but the
        // hybrid SQL mixes chunks from ALL targetKbs — pgvector silently
        // fails the cosine `<=>` operator on dimension mismatch. Previous
        // behavior was zero results or confusing SQL error. Per deep-review
        // P3-1: drop incompatible KBs + log.
        KnowledgeBase firstKb = kbService.findKb(tenantId, targetKbs.get(0));
        if (firstKb == null) return new RetrievalOutcome(List.of(), warnings, "none");
        if (targetKbs.size() > 1) {
            String firstProvider = firstKb.getEmbeddingProvider();
            List<String> compatibleKbs = new ArrayList<>();
            List<String> incompatibleKbs = new ArrayList<>();
            for (String pid : targetKbs) {
                KnowledgeBase kb = kbService.findKb(tenantId, pid);
                if (kb == null) continue;
                if (java.util.Objects.equals(kb.getEmbeddingProvider(), firstProvider)) {
                    compatibleKbs.add(pid);
                } else {
                    incompatibleKbs.add(pid);
                }
            }
            if (!incompatibleKbs.isEmpty()) {
                log.warn("retrieve: dropping {} KB(s) with embedding provider != {} to avoid pgvector "
                                + "dimension mismatch: kept={} dropped={}",
                        incompatibleKbs.size(), firstProvider, compatibleKbs, incompatibleKbs);
                metrics.recordKbDropped(incompatibleKbs.size());
                warnings.add("Skipped " + incompatibleKbs.size() + " knowledge base(s) whose embedding "
                        + "provider differs from '" + firstProvider + "' (vector dimension mismatch): "
                        + incompatibleKbs + ". Search them separately or re-embed with one provider.");
                targetKbs = compatibleKbs;
                if (targetKbs.isEmpty()) return new RetrievalOutcome(List.of(), warnings, "none");
            }
        }

        // Try to embed query
        float[] queryEmbedding = null;
        try {
            queryEmbedding = embeddingService.embed(tenantId, query, firstKb.getEmbeddingProvider());
        } catch (Exception e) {
            log.warn("Embedding failed, falling back to keyword search: {}", e.getMessage());
            metrics.recordDegraded("embedding_failed");
        }
        if (queryEmbedding == null) {
            // Half the search just disappeared and the caller would never know: keyword results
            // still come back, so nothing looks broken — the answers are simply worse. That is
            // exactly the silent degradation G8 exists to surface.
            warnings.add("Semantic search is unavailable (the query could not be embedded) — "
                    + "results came from keyword matching only, so recall is reduced. "
                    + "Check the knowledge base's embedding provider configuration.");
        }

        List<RetrievalResult> results;
        String path;
        ManufacturingTerms terms = terms(tenantId, query);
        KnowledgeScope scope = new KnowledgeScope(query, terms);
        searchQuery = scope.searchText(searchQuery);
        int candidateLimit = scope.constrained() || !searchQuery.equals(query) ? Math.max(50, k) : k;
        List<String> identifiers = scope.requiredPatterns();
        path = queryEmbedding != null ? "hybrid" : "keyword";
        List<RetrievalResult> candidates = queryEmbedding != null
                ? hybridSearch(tenantId, queryEmbedding, searchQuery, targetKbs, candidateLimit, dist, identifiers)
                : keywordSearch(tenantId, searchQuery, targetKbs, candidateLimit, identifiers);
        List<RetrievalResult> eligible = scope.filter(candidates);
        if (scope.shipmentLookup() && eligible.size() == 1) {
            RetrievalResult origin = eligible.getFirst();
            String order = KnowledgeScope.order(origin.getContent());
            if (order != null && targetKbs.contains(origin.getKbPid())) {
                // Follow one explicit work order within the original authorized KB and release.
                var chain = new ArrayList<>(eligible);
                chain.addAll(keywordSearch(tenantId, order, List.of(origin.getKbPid()), 50,
                        new KnowledgeScope(order).requiredPatterns()).stream()
                        .filter(row -> !java.util.Objects.equals(origin.getChunkPid(), row.getChunkPid())).toList());
                eligible = scope.filter(chain);
                if (eligible.size() != 2) eligible = List.of();
            }
        }
        String pattern = scope.parameterPattern();
        var tableCandidates = pattern==null ? List.<RetrievalResult>of()
                : keywordSearch(tenantId, searchQuery, targetKbs, 51, List.of(pattern));
        var tableRows = scope.parameterRows(tableCandidates);
        if (!tableRows.isEmpty()) {
            // Do not truncate conflicting versions before checking completeness.
            if (tableRows.size()>k || tableCandidates.size()>50) {
                warnings.add("Too many matching specification records. Narrow the model or revision.");
                metrics.recordRetrieval(path,System.currentTimeMillis()-startedAt,0);
                return new RetrievalOutcome(List.of(),warnings,path);
            }
            eligible = tableRows;
        }
        results = terms == null ? queryRewriteService.rerank(eligible, query, k)
                : queryRewriteService.rerank(eligible, query, k, terms);
        // G10: drop results below the relevance floor so off-topic queries return empty.
        results = applyRejectionFloor(results, query, scope);
        RelatedConditions.attach(jdbcTemplate, tenantId, results);
        String model = retrievalProperties.getRerankModel();
        if (semanticReranker != null && model != null && !model.isBlank() && !scope.shipmentLookup()) {
            try {
                results = semanticReranker.rank(tenantId,model,query,results);
            } catch (Exception failure) {
                if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
                warnings.add("Semantic reranking unavailable. Original ranking retained.");
            }
        }
        metrics.recordRetrieval(path, System.currentTimeMillis() - startedAt, results.size());
        return new RetrievalOutcome(results, warnings, path);
    }

    /**
     * Hybrid search combining vector distance and BM25 keyword scoring.
     */
    private List<RetrievalResult> hybridSearch(Long tenantId, float[] queryEmbedding, String query,
                                                 List<String> targetKbs, int topK, double threshold, List<String> identifiers) {
        String vectorStr = VectorUtils.toVectorString(queryEmbedding);
        String tsQuery = buildTsQuery(query);
        String placeholders = String.join(",", Collections.nCopies(targetKbs.size(), "?"));

        String sql = "WITH candidates AS ("
                + "SELECT c.pid AS chunk_pid, c.kb_id AS kb_pid, d.pid AS document_pid, "
                + "c.document_version_pid, c.index_release_pid, "
                + "c.chunk_index, c.content, d.doc_name, kb.name AS kb_name, "
                + "CASE WHEN c.embedding IS NOT NULL AND c.embedding_status = 'completed' "
                + "  THEN (c.embedding <=> ?::vector) ELSE 1.0 END AS distance, "
                + "CASE WHEN c.tsv IS NOT NULL AND ?::tsquery @@ c.tsv "
                + "  THEN ts_rank_cd(c.tsv, ?::tsquery) ELSE 0.0 END AS bm25_raw "
                + "FROM ab_kb_chunk c "
                + "JOIN ab_kb_document d ON c.tenant_id = d.tenant_id "
                + "AND c.kb_id = d.kb_id AND c.doc_id = d.pid "
                + "JOIN ab_knowledge_base kb ON c.tenant_id = kb.tenant_id AND c.kb_id = kb.pid "
                + "WHERE c.tenant_id = ? AND c.kb_id IN (" + placeholders + ") "
                + "AND c.index_release_pid = kb.active_index_release_pid "
                + "AND (d.deleted_flag IS NULL OR d.deleted_flag = FALSE) "
                + "AND c.content ~* ? ".repeat(identifiers.size())
                + "AND ("
                + "  (c.embedding IS NOT NULL AND c.embedding_status = 'completed' AND (c.embedding <=> ?::vector) < ?) "
                + "  OR (c.tsv IS NOT NULL AND ?::tsquery @@ c.tsv)"
                + ")"
                + ") "
                + "SELECT *, (1.0 - distance) AS vector_score, "
                + "CASE WHEN (SELECT MAX(bm25_raw) FROM candidates) > 0 "
                + "  THEN bm25_raw / (SELECT MAX(bm25_raw) FROM candidates) ELSE 0.0 END AS bm25_score, "
                + DEFAULT_VECTOR_WEIGHT + " * (1.0 - distance) + " + (1.0 - DEFAULT_VECTOR_WEIGHT) + " * "
                + "CASE WHEN (SELECT MAX(bm25_raw) FROM candidates) > 0 "
                + "  THEN bm25_raw / (SELECT MAX(bm25_raw) FROM candidates) ELSE 0.0 END AS hybrid_score "
                + "FROM candidates ORDER BY hybrid_score DESC LIMIT ?";

        // Params: vectorStr, tsQuery, tsQuery, kbPids..., vectorStr, threshold, tsQuery, limit
        List<Object> params = new ArrayList<>();
        params.add(vectorStr);
        params.add(tsQuery);
        params.add(tsQuery);
        params.add(tenantId);
        params.addAll(targetKbs);
        params.addAll(identifiers);
        params.add(vectorStr);
        params.add(threshold);
        params.add(tsQuery);
        params.add(topK);

        try {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(sql, params.toArray());
            return rows.stream().map(this::mapRow).toList();
        } catch (Exception e) {
            log.error("Hybrid search failed, falling back to vector-only: {}", e.getMessage());
            metrics.recordDegraded("hybrid_sql_failed");
            return vectorOnlySearch(tenantId, queryEmbedding, targetKbs, topK, threshold, identifiers);
        }
    }

    /**
     * BM25 keyword-only fallback when embedding is unavailable.
     *
     * <p><b>catch-pattern P2 weak (Bugfix-0, owner decision 2026-05-28)</b>:
     * the {@code catch (Exception) -> return empty} at the bottom of this
     * method is the bottom of the fallback chain (hybrid → vector-only →
     * keyword-only). Returning empty lets the LLM proceed with no RAG
     * context (graceful degradation); {@code log.error} provides operator
     * signal. Owner accepted as P2 weak rather than migrating to
     * propagation — RAG is an optional augmentation, and an empty result
     * is a valid degraded answer ("no relevant snippets found"). See
     * Bugfix-0 audit docs/backlog/2026-05-27-rag-catch-exception-audit.md
     * cluster 1.
     */
    private List<RetrievalResult> keywordSearch(
            Long tenantId, String query, List<String> targetKbs, int topK, List<String> identifiers) {
        String tsQuery = buildTsQuery(query);
        String placeholders = String.join(",", Collections.nCopies(targetKbs.size(), "?"));

        String sql = "SELECT c.pid AS chunk_pid, c.kb_id AS kb_pid, d.pid AS document_pid, "
                + "c.document_version_pid, c.index_release_pid, "
                + "c.chunk_index, c.content, d.doc_name, kb.name AS kb_name, "
                + "1.0 AS distance, ts_rank_cd(c.tsv, ?::tsquery) AS bm25_raw, "
                + "0.0 AS vector_score, "
                + "ts_rank_cd(c.tsv, ?::tsquery) AS bm25_score, "
                + "ts_rank_cd(c.tsv, ?::tsquery) AS hybrid_score "
                + "FROM ab_kb_chunk c "
                + "JOIN ab_kb_document d ON c.tenant_id = d.tenant_id "
                + "AND c.kb_id = d.kb_id AND c.doc_id = d.pid "
                + "JOIN ab_knowledge_base kb ON c.tenant_id = kb.tenant_id AND c.kb_id = kb.pid "
                + "WHERE c.tenant_id = ? AND c.kb_id IN (" + placeholders + ") "
                + "AND c.index_release_pid = kb.active_index_release_pid "
                + "AND (d.deleted_flag IS NULL OR d.deleted_flag = FALSE) "
                + "AND c.content ~* ? ".repeat(identifiers.size())
                + "AND c.tsv IS NOT NULL AND ?::tsquery @@ c.tsv "
                + "ORDER BY hybrid_score DESC LIMIT ?";

        List<Object> params = new ArrayList<>();
        params.add(tsQuery);
        params.add(tsQuery);
        params.add(tsQuery);
        params.add(tenantId);
        params.addAll(targetKbs);
        params.addAll(identifiers);
        params.add(tsQuery);
        params.add(topK);

        try {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(sql, params.toArray());
            return rows.stream().map(this::mapRow).toList();
        } catch (Exception e) {
            log.error("Keyword search failed: {}", e.getMessage());
            metrics.recordDegraded("keyword_sql_failed");
            return List.of();
        }
    }

    /**
     * Pure vector fallback when hybrid SQL fails (e.g., tsv column missing).
     *
     * <p><b>catch-pattern P2 weak (Bugfix-0, owner decision 2026-05-28)</b>:
     * the {@code catch (Exception) -> return empty} at the bottom of this
     * method is the second tier of the fallback chain hybrid → vector-only
     * → keyword-only (called from hybrid via line 129 on exception). Same
     * P2 weak rationale as {@link #keywordSearch}: empty result = degraded
     * RAG answer; not a hard failure to propagate. See Bugfix-0 audit
     * docs/backlog/2026-05-27-rag-catch-exception-audit.md cluster 1.
     */
    private List<RetrievalResult> vectorOnlySearch(Long tenantId, float[] queryEmbedding,
                                                     List<String> targetKbs, int topK, double threshold, List<String> identifiers) {
        String vectorStr = VectorUtils.toVectorString(queryEmbedding);
        String placeholders = String.join(",", Collections.nCopies(targetKbs.size(), "?"));

        String sql = "SELECT c.pid AS chunk_pid, c.kb_id AS kb_pid, d.pid AS document_pid, "
                + "c.document_version_pid, c.index_release_pid, "
                + "c.chunk_index, c.content, "
                + "(c.embedding <=> ?::vector) AS distance, "
                + "d.doc_name, kb.name AS kb_name "
                + "FROM ab_kb_chunk c "
                + "JOIN ab_kb_document d ON c.tenant_id = d.tenant_id "
                + "AND c.kb_id = d.kb_id AND c.doc_id = d.pid "
                + "JOIN ab_knowledge_base kb ON c.tenant_id = kb.tenant_id AND c.kb_id = kb.pid "
                + "WHERE c.tenant_id = ? AND c.kb_id IN (" + placeholders + ") "
                + "AND c.index_release_pid = kb.active_index_release_pid "
                + "AND (d.deleted_flag IS NULL OR d.deleted_flag = FALSE) "
                + "AND c.content ~* ? ".repeat(identifiers.size())
                + "AND c.embedding IS NOT NULL "
                + "AND c.embedding_status = 'completed' "
                + "AND (c.embedding <=> ?::vector) < ? "
                + "ORDER BY c.embedding <=> ?::vector "
                + "LIMIT ?";

        List<Object> params = new ArrayList<>();
        params.add(vectorStr);
        params.add(tenantId);
        params.addAll(targetKbs);
        params.addAll(identifiers);
        params.add(vectorStr);
        params.add(threshold);
        params.add(vectorStr);
        params.add(topK);

        try {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(sql, params.toArray());
            return rows.stream().map(row -> RetrievalResult.builder()
                    .kbPid((String) row.get("kb_pid"))
                    .documentPid((String) row.get("document_pid"))
                    .documentVersionPid((String) row.get("document_version_pid"))
                    .indexReleasePid((String) row.get("index_release_pid"))
                    .chunkPid((String) row.get("chunk_pid"))
                    .chunkIndex(((Number) row.get("chunk_index")).intValue())
                    .content((String) row.get("content"))
                    .distance(((Number) row.get("distance")).doubleValue())
                    .similarity(1.0 - ((Number) row.get("distance")).doubleValue())
                    .vectorScore(1.0 - ((Number) row.get("distance")).doubleValue())
                    .docName((String) row.get("doc_name"))
                    .kbName((String) row.get("kb_name"))
                    .citationLocator(citationLocator(row))
                    .build()).toList();
        } catch (Exception e) {
            log.error("Vector-only search failed: {}", e.getMessage());
            return List.of();
        }
    }

    /**
     * Build a tsquery string from user input. Splits into terms joined with '|' (OR).
     * CJK runs are expanded into overlapping bigrams matching the index-time
     * segmentation in {@code KbChunkIngestPipeline} (G2) — see
     * {@link com.auraboot.framework.rag.util.CjkBigramSegmenter}.
     */
    static String buildTsQuery(String query) {
        List<String> terms = new java.util.ArrayList<>(CjkBigramSegmenter.tsQueryTerms(query));
        terms.addAll(CjkBigramSegmenter.compoundTerms(query));
        if (terms.isEmpty()) return "";
        return String.join(" | ", terms);
    }

    KnowledgeScope scope(Long tenantId, String query) {
        return new KnowledgeScope(query, terms(tenantId, query));
    }

    private ManufacturingTerms terms(Long tenantId, String query) {
        String current = query.strip();
        return queryRewriteService.terms(tenantId, current.substring(current.lastIndexOf('\n') + 1));
    }

    /**
     * G10 relevance-rejection floor — a query-level no-answer gate: if <em>no</em>
     * returned chunk clears the relevance bar the whole result set is dropped, so
     * an off-topic query degrades to an empty result (a trustworthy "no relevant
     * knowledge" signal) instead of returning chunks that merely share an
     * incidental term. If the best chunk passes, the top-k is returned unchanged.
     *
     * <p>The gate is best-match, not per-chunk, on purpose: filtering individual
     * chunks would discard a relevant-but-low-coverage chunk whenever some other
     * chunk scored higher, returning the wrong chunk and dropping the right one
     * (measured: per-chunk filtering regressed Path-A recall 0.600→0.300 on the
     * golden set while a best-match gate held it at 0.600). The floor's job is "is
     * any match good enough", not reranking.
     *
     * <p>Per chunk the mode-appropriate signal decides: when a real embedding
     * distance is present (hybrid mode, {@code distance < 1.0}) vector similarity
     * gates — a chunk that only matched the keyword OR-branch still carries its
     * true (low) cosine similarity, so vocabulary-overlap off-topic queries are
     * rejected while vector-found paraphrases survive. Otherwise (keyword-fallback,
     * {@code distance == 1.0}, no vector signal) keyword coverage gates. Coverage
     * uses the original user {@code query}, never the synonym-expanded one, so
     * expansion can't dilute the denominator.
     *
     * @see RagRetrievalProperties
     */
    private List<RetrievalResult> applyRejectionFloor(List<RetrievalResult> results, String query, KnowledgeScope scope) {
        if (!retrievalProperties.isRejectionFloorEnabled() || results.isEmpty()) {
            return results;
        }
        double minSim = retrievalProperties.getMinVectorSimilarity();
        double minCov = retrievalProperties.getMinKeywordCoverage();
        boolean anyRelevant = results.stream().anyMatch(r -> {
            boolean hasVector = r.getDistance() < 1.0;
            return hasVector
                    ? r.getSimilarity() >= minSim
                    : KeywordCoverage.coverage(query, r.getContent()) >= minCov || scope.supported(r.getContent());
        });
        // A unique cell has explicit row and column evidence even with low prose coverage.
        if (anyRelevant || !scope.parameterRows(results).isEmpty() || (results.stream().allMatch(row -> row.getDistance() >= 1.0)
                && scope.supportsCell(results))) {
            return results;
        }
        metrics.recordRejectionFloor(results.size());
        return List.of();
    }

    private RetrievalResult mapRow(Map<String, Object> row) {
        double distance = row.get("distance") != null ? ((Number) row.get("distance")).doubleValue() : 1.0;
        double vectorScore = row.get("vector_score") != null ? ((Number) row.get("vector_score")).doubleValue() : 0.0;
        double bm25Score = row.get("bm25_score") != null ? ((Number) row.get("bm25_score")).doubleValue() : 0.0;
        double hybridScore = row.get("hybrid_score") != null ? ((Number) row.get("hybrid_score")).doubleValue() : 0.0;

        return RetrievalResult.builder()
                .kbPid((String) row.get("kb_pid"))
                .documentPid((String) row.get("document_pid"))
                .documentVersionPid((String) row.get("document_version_pid"))
                .indexReleasePid((String) row.get("index_release_pid"))
                .chunkPid((String) row.get("chunk_pid"))
                .chunkIndex(((Number) row.get("chunk_index")).intValue())
                .content((String) row.get("content"))
                .distance(distance)
                .similarity(1.0 - distance)
                .vectorScore(vectorScore)
                .bm25Score(bm25Score)
                .hybridScore(hybridScore)
                .docName((String) row.get("doc_name"))
                .kbName((String) row.get("kb_name"))
                .citationLocator(citationLocator(row))
                .build();
    }

    private String citationLocator(Map<String, Object> row) {
        return "knowledge/"
                + java.util.Objects.toString(row.get("kb_pid"), "")
                + "/documents/"
                + java.util.Objects.toString(row.get("document_pid"), "")
                + "?version="
                + java.util.Objects.toString(row.get("document_version_pid"), "")
                + "&release="
                + java.util.Objects.toString(row.get("index_release_pid"), "")
                + "#chunk-"
                + java.util.Objects.toString(row.get("chunk_index"), "0");
    }


    /**
     * Check if a tenant has any active knowledge bases with embedded chunks.
     *
     * <p>DB errors propagate to caller (AuraBotChatService:619 wraps the entire
     * RAG path in an outer try/catch returning empty context). Bugfix-0
     * (2026-05-27) removed a {@code catch (Exception) -> return false} A1
     * anti-pattern that silently masked schema drift / connection issues as
     * "no KB present", leaving operators with no signal in logs.
     */
    public boolean hasActiveKnowledgeBases(Long tenantId) {
        Integer count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ab_knowledge_base "
                + "WHERE tenant_id = ? AND status = 'active' "
                + "AND (deleted_flag IS NULL OR deleted_flag = FALSE) "
                + "AND chunk_count > 0",
                Integer.class, tenantId);
        return count != null && count > 0;
    }

    /**
     * Resolve which knowledge bases a retrieval may search, and prove every one of them belongs to
     * {@code tenantId} before returning it.
     *
     * <p>This is the tenant boundary for retrieval, and it is the ONLY one: the search SQL below
     * filters chunks by {@code kb_id IN (...)} with no tenant column of its own, so whatever this
     * method returns is searched verbatim. An explicit {@code kbPids} that named another tenant's
     * KB would be read straight across the boundary — no error, no warning, no empty result, just
     * one tenant's visitor answered out of another's knowledge. {@code ImAiService} never scopes,
     * and {@code CsMessageService} scoping correctly is a discipline, not a guarantee; the guarantee
     * has to live here.
     *
     * <p>An explicit list is therefore verified, not trusted. If any requested pid is not owned by
     * this tenant (whether it belongs to someone else or does not exist), the whole request is
     * refused rather than silently narrowed — a silent drop would let a caller probe pid by pid,
     * unseen, and would hide the caller's own bug behind a quietly worse answer. The message names
     * no pid, so a rejected request cannot be used to enumerate which ids exist.
     *
     * <p>An empty list means "every active KB this tenant owns" and is resolved by the same
     * tenant-scoped query — it can only ever return this tenant's KBs.
     */
    private List<String> resolveTargetKbs(Long tenantId, List<String> kbPids) {
        return accessPolicy.resolveReadable(tenantId, kbPids);
    }
}

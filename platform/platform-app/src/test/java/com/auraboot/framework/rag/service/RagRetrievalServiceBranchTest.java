package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.config.RagRetrievalProperties;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.entity.KnowledgeBase;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.Collections;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@DisplayName("RagRetrievalService branch coverage")
class RagRetrievalServiceBranchTest {

    @Mock private EmbeddingService embeddingService;
    @Mock private KnowledgeBaseService kbService;
    @Mock private QueryRewriteService queryRewriteService;
    @Mock private JdbcTemplate jdbcTemplate;
    @Mock private KnowledgeBaseAccessPolicy accessPolicy;

    private RagRetrievalService service;
    private RagRetrievalProperties props;

    @BeforeEach
    void setUp() {
        props = new RagRetrievalProperties();
        service = new RagRetrievalService(embeddingService, kbService, queryRewriteService, jdbcTemplate,
                new RagRetrievalMetrics(new io.micrometer.core.instrument.simple.SimpleMeterRegistry()),
                props, accessPolicy);
        // Every retrieve(…, List.of("kb1"), …) below now runs an ownership check first:
        // resolveTargetKbs queries `... WHERE tenant_id = ? AND pid IN (?)` before searching, and
        // refuses if the requested pid is not owned. In these unit tests kb1 IS the tenant's, so the
        // ownership query returns it. (Two varargs — tenant + pid — so this does not collide with the
        // single-vararg empty-list query `... AND status = 'active'` a couple of tests stub for
        // themselves.) These branch tests are about degradation and ranking, not the boundary; the
        // boundary itself is asserted in RagRetrievalTenantScopingIT against a real database.
        lenient().when(accessPolicy.resolveReadable(eq(1L), eq(List.of("kb1"))))
                .thenReturn(List.of("kb1"));
        lenient().when(accessPolicy.resolveReadable(eq(1L), eq(null)))
                .thenReturn(List.of());
    }

    @Test
    @DisplayName("retrieve returns empty for null query")
    void retrieveNullQuery() {
        assertTrue(service.retrieve(1L, null, null, null, null).isEmpty());
    }

    @Test
    @DisplayName("retrieve returns empty for blank query")
    void retrieveBlankQuery() {
        assertTrue(service.retrieve(1L, "   ", null, null, null).isEmpty());
    }

    @Test
    @DisplayName("retrieve returns empty when no active KBs found")
    void retrieveNoActiveKbs() {
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult("q", "q", false));
        when(accessPolicy.resolveReadable(eq(1L), eq(null)))
                .thenReturn(Collections.emptyList());

        List<RetrievalResult> result = service.retrieve(1L, "q", null, null, null);
        assertTrue(result.isEmpty());
    }

    @Test
    @DisplayName("retrieve returns empty when first KB lookup yields null")
    void retrieveNullFirstKb() {
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult("q", "q", false));
        when(kbService.findKb(1L, "kb1")).thenReturn(null);

        List<RetrievalResult> result = service.retrieve(1L, "q", List.of("kb1"), null, null);
        assertTrue(result.isEmpty());
    }

    @Test
    @DisplayName("retrieve falls back to keyword search when embedding throws")
    void retrieveEmbeddingFails() {
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult("q", "q", false));
        KnowledgeBase kb = new KnowledgeBase();
        kb.setEmbeddingProvider("openai");
        when(kbService.findKb(1L, "kb1")).thenReturn(kb);
        when(embeddingService.embed(eq(1L), eq("q"), eq("openai")))
                .thenThrow(new RuntimeException("api down"));
        when(jdbcTemplate.queryForList(anyString(), any(Object[].class)))
                .thenThrow(new RuntimeException("sql"));
        when(queryRewriteService.rerank(any(), eq("q"), eq(5))).thenReturn(List.of());

        List<RetrievalResult> result = service.retrieve(1L, "q", List.of("kb1"), null, null);
        assertTrue(result.isEmpty());
        verify(queryRewriteService).rerank(any(), eq("q"), eq(5));
    }

    @Test
    @DisplayName("retrieve clamps topK above 20")
    void retrieveClampTopK() {
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult("q", "q", false));
        KnowledgeBase kb = new KnowledgeBase();
        kb.setEmbeddingProvider("openai");
        when(kbService.findKb(1L, "kb1")).thenReturn(kb);
        when(embeddingService.embed(eq(1L), eq("q"), eq("openai"))).thenReturn(new float[]{0.1f, 0.2f});
        lenient().when(jdbcTemplate.queryForList(anyString(), any(Object[].class))).thenReturn(List.of());
        when(queryRewriteService.rerank(any(), eq("q"), eq(20))).thenReturn(List.of());

        service.retrieve(1L, "q", List.of("kb1"), 999, 0.5);
        verify(queryRewriteService).rerank(any(), eq("q"), eq(20));
    }

    @Test
    @DisplayName("hasActiveKnowledgeBases returns true when count > 0")
    void hasActiveTrue() {
        when(jdbcTemplate.queryForObject(anyString(), eq(Integer.class), eq(1L))).thenReturn(3);
        assertTrue(service.hasActiveKnowledgeBases(1L));
    }

    @Test
    @DisplayName("hasActiveKnowledgeBases returns false when count is zero")
    void hasActiveZero() {
        when(jdbcTemplate.queryForObject(anyString(), eq(Integer.class), eq(1L))).thenReturn(0);
        assertFalse(service.hasActiveKnowledgeBases(1L));
    }

    @Test
    @DisplayName("hasActiveKnowledgeBases returns false when count is null")
    void hasActiveNull() {
        when(jdbcTemplate.queryForObject(anyString(), eq(Integer.class), eq(1L))).thenReturn(null);
        assertFalse(service.hasActiveKnowledgeBases(1L));
    }

    @Test
    @DisplayName("hasActiveKnowledgeBases propagates DB error (no silent swallow)")
    void hasActiveBubblesExceptionUpToCaller() {
        // Bugfix-0 (2026-05-27): line 309 catch(Exception){return false} was an A1
        // anti-pattern that masked DB schema drift / connection errors as "no KB".
        // Caller AuraBotChatService:619 already wraps RAG in outer try/catch returning
        // empty, so propagation here gives operators an observable error in logs while
        // still degrading the user-visible response gracefully via the outer boundary.
        // See docs/plans/2026-05/2026-05-27-aurabot-memory-knowledge-assessment-and-plan.md §2.5 缺陷 2.
        when(jdbcTemplate.queryForObject(anyString(), eq(Integer.class), eq(1L)))
                .thenThrow(new RuntimeException("db"));
        assertThrows(RuntimeException.class, () -> service.hasActiveKnowledgeBases(1L));
    }




    // ─────────────────────── G10 relevance-rejection floor ───────────────────────

    private static RetrievalResult chunk(String content, double distance) {
        return RetrievalResult.builder()
                .chunkPid("c-" + Integer.toHexString(content.hashCode()))
                .content(content)
                .distance(distance)
                .similarity(1.0 - distance)
                .build();
    }

    private void stubKeywordMode(String query) {
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult(query, query, false));
        KnowledgeBase kb = new KnowledgeBase();
        kb.setEmbeddingProvider("openai");
        when(kbService.findKb(1L, "kb1")).thenReturn(kb);
        when(embeddingService.embed(eq(1L), eq(query), eq("openai"))).thenReturn(null); // keyword-fallback
        lenient().when(jdbcTemplate.queryForList(anyString(), any(Object[].class))).thenReturn(List.of());
    }

    @Test
    @DisplayName("rejection floor (keyword mode): drops the whole set when no chunk clears coverage")
    void rejectionFloorKeywordModeDropsWholeSetWhenNoneClears() {
        String query = "数据字典";
        stubKeywordMode(query);
        // Both chunks are off-topic for the query → coverage 0 → no chunk clears → empty.
        RetrievalResult off1 = chunk("command execution pipeline and audit log", 1.0);
        RetrievalResult off2 = chunk("plugin lifecycle and permission binding", 1.0);
        when(queryRewriteService.rerank(any(), eq(query), anyInt())).thenReturn(List.of(off1, off2));

        assertTrue(service.retrieve(1L, query, List.of("kb1"), null, null).isEmpty());
    }

    @Test
    @DisplayName("rejection floor (keyword mode): keeps the whole top-k (incl. low-coverage chunk) when the best clears")
    void rejectionFloorKeywordModeKeepsSetWhenBestClears() {
        String query = "数据字典";
        stubKeywordMode(query);
        // The relevant chunk clears the floor; a lower-coverage neighbor is kept too
        // (best-match gate, not per-chunk filtering — the relevant chunk must never be cut).
        RetrievalResult relevant = chunk("数据字典 字段 元数据 配置说明", 1.0);   // coverage 1.0
        RetrievalResult weakNeighbor = chunk("配置 与 字段 校验", 1.0);          // partial coverage
        when(queryRewriteService.rerank(any(), eq(query), anyInt())).thenReturn(List.of(relevant, weakNeighbor));

        List<RetrievalResult> result = service.retrieve(1L, query, List.of("kb1"), null, null);

        assertEquals(2, result.size());
        assertSame(relevant, result.get(0));
    }

    @Test
    @DisplayName("rejection floor (hybrid mode): drops the set when every chunk is below the similarity floor")
    void rejectionFloorHybridModeDropsWholeSetWhenAllLowSimilarity() {
        String query = "q";
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult(query, query, false));
        KnowledgeBase kb = new KnowledgeBase();
        kb.setEmbeddingProvider("openai");
        when(kbService.findKb(1L, "kb1")).thenReturn(kb);
        when(embeddingService.embed(eq(1L), eq(query), eq("openai"))).thenReturn(new float[]{0.1f, 0.2f});
        lenient().when(jdbcTemplate.queryForList(anyString(), any(Object[].class))).thenReturn(List.of());
        // hybrid mode → real cosine distance present, so the vector-similarity leg gates.
        RetrievalResult far1 = chunk("irrelevant lexical content", 0.95);  // similarity 0.05 < 0.20
        RetrievalResult far2 = chunk("another off-topic chunk", 0.90);     // similarity 0.10 < 0.20
        when(queryRewriteService.rerank(any(), eq(query), anyInt())).thenReturn(List.of(far1, far2));

        assertTrue(service.retrieve(1L, query, List.of("kb1"), null, null).isEmpty());
    }

    @Test
    @DisplayName("rejection floor (hybrid mode): keeps the set when a chunk clears the similarity floor")
    void rejectionFloorHybridModeKeepsSetWhenSimilarChunkPresent() {
        String query = "q";
        when(queryRewriteService.rewrite(anyString()))
                .thenReturn(new QueryRewriteService.QueryRewriteResult(query, query, false));
        KnowledgeBase kb = new KnowledgeBase();
        kb.setEmbeddingProvider("openai");
        when(kbService.findKb(1L, "kb1")).thenReturn(kb);
        when(embeddingService.embed(eq(1L), eq(query), eq("openai"))).thenReturn(new float[]{0.1f, 0.2f});
        lenient().when(jdbcTemplate.queryForList(anyString(), any(Object[].class))).thenReturn(List.of());
        RetrievalResult near = chunk("the relevant chunk", 0.40);   // similarity 0.60 ≥ 0.20
        RetrievalResult far = chunk("a weak neighbor", 0.95);       // similarity 0.05 < 0.20
        when(queryRewriteService.rerank(any(), eq(query), anyInt())).thenReturn(List.of(near, far));

        List<RetrievalResult> result = service.retrieve(1L, query, List.of("kb1"), null, null);

        assertEquals(2, result.size());
        assertSame(near, result.get(0));
    }

    @Test
    @DisplayName("rejection floor disabled: keeps even an entirely off-topic set")
    void rejectionFloorDisabledKeepsEverything() {
        props.setRejectionFloorEnabled(false);
        String query = "数据字典";
        stubKeywordMode(query);
        RetrievalResult off1 = chunk("command execution pipeline", 1.0);
        RetrievalResult off2 = chunk("plugin lifecycle", 1.0);
        when(queryRewriteService.rerank(any(), eq(query), anyInt())).thenReturn(List.of(off1, off2));

        assertEquals(2, service.retrieve(1L, query, List.of("kb1"), null, null).size());
    }

    @Test
    @DisplayName("buildTsQuery returns empty for null/blank")
    void buildTsQueryEmptyForBlank() {
        assertEquals("", RagRetrievalService.buildTsQuery(null));
        assertEquals("", RagRetrievalService.buildTsQuery("   "));
    }

    @Test
    @DisplayName("buildTsQuery joins Latin words with OR")
    void buildTsQueryLatin() {
        assertEquals("hello | world", RagRetrievalService.buildTsQuery("hello world"));
    }

    @Test
    @DisplayName("buildTsQuery expands CJK runs into overlapping bigrams (G2)")
    void buildTsQueryCjk() {
        String out = RagRetrievalService.buildTsQuery("命令执行");
        assertEquals("命令 | 令执 | 执行", out);
    }

    @Test
    @DisplayName("buildTsQuery flushes Latin buffer before CJK run")
    void buildTsQueryMixed() {
        String out = RagRetrievalService.buildTsQuery("foo权限bar");
        assertEquals("foo | 权限 | bar", out);
    }

    @Test
    @DisplayName("buildTsQuery skips punctuation, keeps underscore and digits")
    void buildTsQueryPunctuationSkipped() {
        String out = RagRetrievalService.buildTsQuery("foo_1, bar!");
        assertEquals("foo_1 | bar", out);
    }

    @Test
    @DisplayName("buildTsQuery on punctuation-only input returns empty")
    void buildTsQueryPunctOnly() {
        assertEquals("", RagRetrievalService.buildTsQuery("!!!,."));
    }

    @Test
    void keywordFallbackFollowsAnExactOrderAndKeepsTheDegradationWarning() {
        String query = "BA25 涉及的最终客户";
        KnowledgeBase kb = new KnowledgeBase();
        kb.setEmbeddingProvider("offline");
        when(kbService.findKb(1L, "kb1")).thenReturn(kb);
        var actual = new RagRetrievalService(embeddingService, kbService,
                new QueryRewriteService(new com.auraboot.framework.rag.config.SynonymConfig()), jdbcTemplate,
                new RagRetrievalMetrics(new io.micrometer.core.instrument.simple.SimpleMeterRegistry()), props, accessPolicy);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        when(jdbcTemplate.queryForList(anyString(), any(Object[].class))).thenAnswer(invocation -> {
            int call = calls.incrementAndGet();
            assertTrue(invocation.getArgument(0, String.class).contains("c.index_release_pid = kb.active_index_release_pid"));
            assertTrue(java.util.Arrays.toString(invocation.getArguments()).contains(call == 1 ? "BA25" : "PO32"));
            return List.of(java.util.Map.of("chunk_index", 0, "chunk_pid", "c" + call, "kb_pid", "kb1", "index_release_pid", "v2",
                    "content", call == 1 ? "批次 BA25 工单 PO32" : "工单 PO32 发给客户甲"));
        });
        var result = actual.retrieveWithDiagnostics(1L, query, List.of("kb1"), 5, null);
        assertEquals(2, calls.get());
        assertEquals(2, result.getResults().size());
        assertEquals("keyword", result.getPath());
        assertFalse(result.getWarnings().isEmpty());
    }
}

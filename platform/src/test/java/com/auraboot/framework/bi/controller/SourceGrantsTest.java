package com.auraboot.framework.bi.controller;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.runtime.SharedDatasets;
import com.auraboot.framework.meta.entity.NamedQuery;
import com.auraboot.framework.meta.mapper.NamedQueryMapper;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

class SourceGrantsTest {
    @Test
    void tenModelCardsNeverEnumerateUnrelatedQueriesInEitherEntryPoint() {
        var catalog = mock(SharedDatasets.class);
        var named = mock(NamedQueryService.class);
        var mapper = mock(NamedQueryMapper.class);
        var permissions = mock(PermissionEvaluator.class);
        var controller =
                new SharedDatasetController(
                        catalog, null, named, mapper, permissions, null, null, null, null, null);
        var model =
                new ObjectMapper()
                        .createObjectNode()
                        .put("kind", "model")
                        .put("modelCode", "orders");
        var allowed = new java.util.concurrent.atomic.AtomicBoolean(true);
        when(permissions.canAction(7L, "orders", "read")).thenAnswer(i -> allowed.get());
        when(catalog.discover(any(), anyString(), anyString(), anyString(), anyString(), anyInt()))
                .thenAnswer(
                        invocation -> {
                            java.util.function.Function<
                                            java.util.Set<String>,
                                            java.util.function.Predicate<
                                                    com.fasterxml.jackson.databind.JsonNode>>
                                    factory = invocation.getArgument(0);
                            var read = factory.apply(java.util.Set.of());
                            for (int card = 0; card < 10; card++)
                                assertEquals(allowed.get(), read.test(model));
                            return new SharedDatasets.SourcePage(List.of(), null);
                        });
        var previous = MetaContext.getCurrentMemberId();
        try {
            MetaContext.setMemberId(7L);
            controller.businessSources("", "all", "", "", 12);
            allowed.set(false);
            controller.explorationSources("", "all", "", "", 12);
            verifyNoInteractions(named, mapper);
            verify(permissions, times(2)).canAction(7L, "orders", "read");
        } finally {
            MetaContext.setMemberId(previous);
        }
    }

    @Test
    void grantsAreLazySharedAcrossSourcesAndRecheckedAfterRevocation() {
        var mapper = new ObjectMapper();
        var q = new NamedQuery();
        q.setCode("orders");
        q.setStatus("published");
        q.setResourceCode("sales");
        q.setActionCode("read");
        var calls = new AtomicInteger();
        var semantic = new AtomicInteger();
        var grants =
                SourceGrants.forRequest(
                        List.of(q),
                        (resource, action) -> {
                            calls.incrementAndGet();
                            return resource.equals("sales") && action.equals("read");
                        },
                        () -> semantic.incrementAndGet() == 1);
        var model = mapper.createObjectNode().put("kind", "model").put("modelCode", "sales");
        var query = mapper.createObjectNode().put("kind", "namedQuery").put("queryCode", "orders");
        var metric = mapper.createObjectNode().put("kind", "semantic");
        for (int i = 0; i < 800; i++) {
            assertTrue(grants.test(model));
            assertTrue(grants.test(query));
        }
        assertEquals(1, calls.get());
        assertEquals(0, semantic.get());
        assertTrue(grants.test(metric));
        assertTrue(grants.test(metric));
        assertEquals(1, semantic.get());
        assertFalse(grants.test(query.deepCopy().put("queryCode", "missing")));
        assertFalse(grants.test(mapper.createObjectNode()));
        assertFalse(SourceGrants.forRequest(List.of(q), (r, a) -> false, () -> false).test(query));
        q.setConnectorPid("external");
        assertFalse(SourceGrants.forRequest(List.of(q), (r, a) -> true, () -> true).test(query));
        q.setConnectorPid(null);
        q.setStatus("draft");
        assertFalse(SourceGrants.forRequest(List.of(q), (r, a) -> true, () -> true).test(query));
    }
}

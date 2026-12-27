package com.auraboot.framework.agent.provider;

import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.service.DynamicDataService;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.IntStream;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class RelatedSetQueryTest {
    private final DynamicDataService data = mock(DynamicDataService.class);
    private final RelatedSetQuery query = new RelatedSetQuery(null, null, null, null, null, null, data, null, null);
    private final Instant now = Instant.parse("2026-12-27T10:00:00Z");

    @Test void paginationIsExactOrFailsClosed() {
        var first = IntStream.range(0, 100).mapToObj(i -> Map.<String, Object>of("pid", "p" + i)).toList();
        when(data.list(eq("item"), any())).thenReturn(PaginationResult.of(first, 101L, 1, 100))
                .thenReturn(PaginationResult.of(List.of(Map.of("pid", "last")), 101L, 2, 100));
        assertEquals("last", query.read("item", List.of(), "").getLast().get("pid"));
        when(data.list(eq("item"), any())).thenReturn(PaginationResult.of(first, 101L, 1, 100))
                .thenReturn(PaginationResult.of(List.of(first.getFirst()), 101L, 2, 100));
        assertThrows(IllegalArgumentException.class, () -> query.read("item", List.of(), ""));
        when(data.list(eq("item"), any())).thenReturn(PaginationResult.of(first, 5001L, 1, 100));
        assertThrows(IllegalArgumentException.class, () -> query.read("item", List.of(), ""));
    }

    @Test void twoSiblingsCannotSupplyDifferentHalvesOfOneMatch() {
        var route = new RelatedSetQuery.Route(List.of(), List.of(
                new RelatedRecordQuery.Edge("job", "Job", "asset", "Asset", true),
                new RelatedRecordQuery.Edge("usage", "Usage", "job", "Job", true),
                new RelatedRecordQuery.Edge("part", "Part", "part", "Part", false)), null);
        var rule = new RelatedSetQuery.Rule(route, false,
                List.of(new SetCriterion(1, "open", r -> Boolean.TRUE.equals(r.get("open")))), "");
        var ids = query.matches(rule, List.of(
                List.of(Map.of("pid", "A"), Map.of("pid", "B")),
                List.of(Map.of("pid", "1", "asset", "A", "open", true),
                        Map.of("pid", "2", "asset", "A", "open", false),
                        Map.of("pid", "3", "asset", "B", "open", true)),
                List.of(Map.of("pid", "x", "job", "2", "part", "P"),
                        Map.of("pid", "y", "job", "3", "part", "P")),
                List.of(Map.of("pid", "P"))), Map.of());
        assertEquals(Set.of("B"), ids);
    }

    @Test void splitPlanStillRequiresOneWitnessAndMixedNegationFailsClosed() {
        var jobs = new RelatedRecordQuery.Edge("job", "Job", "asset", "Asset", true);
        var parts = new RelatedRecordQuery.Edge("usage", "Usage", "job", "Job", true);
        var parent = new RelatedSetQuery.Route(List.of(), List.of(jobs), null);
        var child = new RelatedSetQuery.Route(List.of(), List.of(jobs, parts), null);
        var rule = new RelatedSetQuery.Rule(parent, false,
                List.of(new SetCriterion(1, "open", r -> Boolean.TRUE.equals(r.get("open")))), "");
        var rules = new java.util.ArrayList<>(List.of(new RelatedSetQuery.Rule(child, false, List.of(), ""), rule));
        RelatedSetQuery.bindSharedPaths(rules);
        assertEquals(1, rules.size());
        assertEquals(child, rules.getFirst().route());
        assertEquals(rule.filters(), rules.getFirst().filters());
        rules.add(new RelatedSetQuery.Rule(parent, true, List.of(), ""));
        assertThrows(IllegalArgumentException.class, () -> RelatedSetQuery.bindSharedPaths(rules));
    }

    @Test void labelsRequirePermissionAndRollingWindowExcludesFuture() {
        var fields = Map.of("at", new DslToolProvider.FieldSchemaInfo("datetime", false, false, Map.of(), null, "Time"),
                "cost", new DslToolProvider.FieldSchemaInfo("money", false, false, Map.of(), null, "Cost"));
        var nodes = List.of(new RelatedRecordQuery.Node("a", "A", null, Set.of("at"), fields));
        assertEquals(Set.of("Time"), SetCriterion.definitions(nodes.getFirst()).keySet());
        assertThrows(IllegalArgumentException.class, () -> SetCriterion.parse(nodes,
                Map.of("level", 0, "field", "Cost", "op", "gt", "value", "1"), now));
        var test = SetCriterion.parse(nodes, Map.of("level", 0, "field", "Time", "op", "days", "value", "30"), now);
        assertTrue(test.test(Map.of("at", now.minusSeconds(2592000))));
        assertFalse(test.test(Map.of("at", now.minusSeconds(2592001))));
        assertFalse(test.test(Map.of("at", now.plusSeconds(1))));
    }
}

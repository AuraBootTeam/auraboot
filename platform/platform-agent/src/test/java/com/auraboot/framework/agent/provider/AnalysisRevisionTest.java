package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedAggregation.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class AnalysisRevisionTest {
    @Test
    void drillNeverCopiesGroupThresholdToIndividualsOrEditsOriginal() {
        var plan =
                Map.<String, Object>of(
                        "groupBy",
                        "Region",
                        "having",
                        Map.of("metric", 1),
                        "limit",
                        3,
                        "orderBy",
                        Map.of());
        var base = Map.<String, Object>of("aggregate", plan, "scope", Map.of("keyword", "A"));
        var changed = AnalysisRevision.revise(base, Map.of("op", "drill", "group", "East"));
        assertEquals(Map.of("groupBy", "each"), changed.get("aggregate"));
        assertEquals(base.get("scope"), changed.get("scope"));
        assertEquals(3, plan.get("limit"));
        assertThrows(
                IllegalArgumentException.class,
                () -> AnalysisRevision.revise(changed, Map.of("op", "drill", "group", "X")));
    }

    @Test
    void neverRemoveOnlyPredicateOrChangeScope() {
        var base = Map.<String, Object>of("rules", List.of("a"));
        assertThrows(
                IllegalArgumentException.class,
                () -> AnalysisRevision.revise(base, Map.of("op", "remove", "position", 1)));
        assertThrows(
                IllegalArgumentException.class,
                () ->
                        AnalysisRevision.revise(
                                base, Map.of("op", "add", "rule", Map.of(), "scope", Map.of())));
        var changed = AnalysisRevision.revise(base, Map.of("op", "add", "rule", Map.of()));
        assertEquals(base, AnalysisRevision.revise(changed, Map.of("op", "remove", "position", 2)));
    }

    @Test
    void robustComparisonExcludesIncompletePairsAndDoesNotHideOffsets() {
        var groups = new ArrayList<Group>();
        for (int x : List.of(100, 101, 102, 100, 99, 190))
            groups.add(
                    new Group(
                            "g" + x,
                            List.of(
                                    new Cell(BigDecimal.valueOf(x), 1),
                                    new Cell(BigDecimal.valueOf(100), 1))));
        groups.add(new Group("missing", Arrays.asList(null, new Cell(BigDecimal.ONE, 1))));
        var result = MetricDiagnosis.compare(groups, 0, 1);
        assertTrue(result.get("summary").toString().contains("净变化 92"));
        var rows = (List<?>) result.get("details");
        assertEquals(6, rows.size());
        assertEquals(true, ((Map<?, ?>) rows.getFirst()).get("outlier"));
        assertEquals("90", ((Map<?, ?>) rows.getFirst()).get("delta"));
        assertEquals(
                1,
                rows.stream()
                        .filter(r -> Boolean.TRUE.equals(((Map<?, ?>) r).get("outlier")))
                        .count());
    }

    @Test
    void confirmedSelectionCannotContainDuplicatesOrSkippedRows() {
        var lines =
                List.of(
                        new AnalysisActions.Line(null, "ready", null),
                        new AnalysisActions.Line(null, "duplicate", null));
        assertEquals(Set.of(0), AnalysisActions.selection(List.of(0), lines));
        for (var indices :
                List.of(List.of(0, 0), List.of(-1), List.of(2), List.of(1), List.<Integer>of())) {
            assertThrows(
                    IllegalArgumentException.class,
                    () -> AnalysisActions.selection(indices, lines));
        }
    }
}

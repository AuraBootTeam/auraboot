package com.auraboot.framework.aurabot.service;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class SetPlanCoverageTest {
    @Test void exclusionsCannotBeDroppedBetweenDiscoveryAndExecution() {
        var turn = new SetPlanCoverage();
        assertTrue(turn.allows("list_assets"));
        turn.observe(Map.of("inspect", List.of("History")), Map.of("outcome", "definitions", "level", 1,
                "fields", Map.of("type", List.of("Call", "Visit"))), "No Call or Visit");
        assertFalse(turn.allows("list_assets"));
        assertTrue(turn.allows("platform_filter_set"));
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("Orders")))));
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("History"), "filters", List.of(Map.of("value", "Call"))))));
        assertNull(turn.correction(List.of(Map.of("path", List.of("History"), "filters", List.of(Map.of("value", "Call,Visit"))))));
    }

    @Test void unavailableNamedTargetCannotBeReplacedWithAnIntermediateField() {
        var turn = new SetPlanCoverage();
        turn.observe(Map.of("inspect", List.of("Jobs", "Lines", "Parts（Reference）")),
                Map.of("outcome", "definitions"), "Select equipment by Parts name");
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("Jobs", "Lines")))));
        assertNull(turn.correction(List.of(Map.of("path", List.of("Jobs", "Lines", "Parts（Reference）")))));
    }
}

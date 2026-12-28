package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RepairObservation.*;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.agent.provider.ObservationStore.Case;

import org.junit.jupiter.api.Test;

import java.util.*;

class RepairObservationTest {
    private final Group group = new Group("asset", "fault");

    private static Case find(List<Case> rows, String pid) {
        return rows.stream().filter(c -> c.pid().equals(pid)).findFirst().orElseThrow();
    }

    @Test
    void outcomesRequireOneExactResult() {
        assertEquals("inspection", outcome(List.of(), "result"));
        assertEquals("requested", outcome(List.of(Map.of()), "result"));
        assertEquals("rejected", outcome(List.of(Map.of("result", "不通过")), "result"));
        assertEquals("uncertain", outcome(List.of(Map.of("result", "疑似通过")), "result"));
        assertEquals(
                "uncertain",
                outcome(List.of(Map.of("result", "通过"), Map.of("result", "不通过")), "result"));
        assertEquals("passed", outcome(List.of(Map.of("result", "通过")), "result"));
    }

    @Test
    void baselineDistinguishesExistingSiblingsAndOtherDevicesFromNewlyVisibleFaults() {
        var initial = new Evidence("old", "device", group, Set.of("old", "sibling"), "passed");
        var before = assess(Map.of("old", initial), Set.of("old"), Map.of(), 100).getFirst();
        var matching =
                new Evidence(
                        "current", "device", group, Set.of("old", "sibling", "new"), "inspection");
        var other =
                new Evidence(
                        "other",
                        "other",
                        new Group("other", "fault"),
                        Set.of("other", "x"),
                        "inspection");
        var rows = Map.of("old", initial, "sibling", matching, "new", matching, "other", other);
        var cases = assess(rows, rows.keySet(), Map.of("old", before), 200);
        assertEquals("passed", find(cases, "old").status());
        assertEquals("recurring", find(cases, "new").status());
        assertEquals("inspection", find(cases, "sibling").status());
        assertEquals("inspection", find(cases, "other").status());
        assertEquals(
                "inspection",
                assess(Map.of("new", matching), Set.of("new"), Map.of("old", before), 300)
                        .getFirst()
                        .status());
    }

    @Test
    void pendingInspectionNeverBecomesActionableThroughReminder() {
        var evidence = new Evidence("job", "device", group, Set.of("job", "other"), "requested");
        var rows = Map.of("job", evidence);
        var current = assess(rows, rows.keySet(), Map.of(), 10).getFirst();
        for (long now : List.of(86410L, 86411L, 86500L)) {
            current = assess(rows, rows.keySet(), Map.of("job", current), now).getFirst();
            assertEquals("reviewDue", current.status());
            assertEquals(1, current.reminders());
            assertFalse(actionable(current.status()));
        }
    }

    @Test
    void noAlertsForSingletonOrMissingDevice() {
        var row = new Evidence("job", "device", group, Set.of("job"), "inspection");
        assertTrue(assess(Map.of("job", row), Set.of("job"), Map.of(), 0).isEmpty());
        assertTrue(assess(Map.of(), Set.of("job"), Map.of(), 0).isEmpty());
    }
}

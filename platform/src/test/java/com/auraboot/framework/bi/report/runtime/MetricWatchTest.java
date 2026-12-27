package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.time.*;
import java.util.List;

class MetricWatchTest {
    @Test
    void holidayAndWorkingSaturday() {
        var saturday = LocalDate.parse("2027-01-02");
        var work = new Policy(List.of(saturday), 1, null, null, null);
        var start = Instant.parse("2026-12-31T10:00:00Z");
        assertEquals(
                Instant.parse("2027-01-02T08:00:00Z"),
                calendar("0 0 8 * * *", "UTC", start, true, List.of(saturday.minusDays(1)), work));
        assertThrows(
                Problem.class,
                () -> calendar("0 0 8 * * *", "UTC", start, true, List.of(saturday), work));
    }

    @Test
    void missingValuesResetConsecutiveIncreases() {
        var p = new Policy(null, 3, "total", "RISE", null);
        var first = MetricWatch.evaluate(p, "1", null);
        var second = MetricWatch.evaluate(p, "2", first);
        assertFalse(second.triggered());
        assertTrue(MetricWatch.evaluate(p, "3", second).triggered());
        var gap = MetricWatch.evaluate(p, null, second);
        assertFalse(MetricWatch.evaluate(p, "4", gap).triggered());
        assertFalse(MetricWatch.evaluate(p, "2", second).triggered());
    }

    @Test
    void exactThresholdAndPolicyValidation() {
        var p = new Policy(null, 1, "x", "GT", "9007199254740992");
        assertTrue(MetricWatch.evaluate(p, "9007199254740993", null).triggered());
        assertFalse(MetricWatch.evaluate(p, p.limit(), null).triggered());
        assertThrows(
                Problem.class, () -> MetricWatch.validate(new Policy(null, 2, null, null, null)));
        assertThrows(
                Problem.class, () -> MetricWatch.validate(new Policy(null, 3, "x", "LT", "NaN")));
    }

    @Test
    void transitionsAreOrderedAndCannotBeReplayed() {
        var hit = MetricWatch.evaluate(new Policy(null, 1, "amount", "GT", "3"), "5", null);
        var active = hit.advance("OPEN", null);
        assertThrows(Problem.class, () -> active.advance("OPEN", null));
        assertThrows(Problem.class, () -> active.advance("TRACKING", " "));
        var closed = active.advance("TRACKING", "checked").advance("REVIEW", null);
        assertEquals("checked", closed.resolution());
        assertThrows(Problem.class, () -> closed.advance("CLOSED", null));
    }

    @Test
    void annotationRequiresVisiblePageAndText() {
        assertTrue(RunLedger.validNote(new RunLedger.Annotation(1, "CONCLUSION", "done"), 1));
        assertFalse(RunLedger.validNote(new RunLedger.Annotation(2, "NOTE", "x"), 1));
        assertFalse(RunLedger.validNote(new RunLedger.Annotation(1, "NOTE", " "), 1));
    }
}

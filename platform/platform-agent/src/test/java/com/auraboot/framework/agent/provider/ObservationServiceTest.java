package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.ObservationService.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.*;

class ObservationServiceTest {
    @Test
    void revocationPreservesSuccessfulAndExcludedRows() {
        for (String status :
                List.of(
                        "ready",
                        "pending",
                        "failed",
                        "excluded",
                        "success",
                        "conflict",
                        "denied")) {
            var line =
                    new AnalysisActions.Line(
                            null, status, "success".equals(status) ? "receipt" : null);
            var cancelled = AnalysisActions.cancelPending(line);
            if (Set.of("ready", "pending", "failed").contains(status))
                assertEquals("cancelled", cancelled.status());
            else assertSame(line, cancelled);
        }
    }

    @Test
    void aTaskIsNotEvidenceAndRemindersAreRateLimited() {
        var first = next(null, "p", "Account", false, 100);
        assertEquals("attention", first.status());
        var task = next(first, "p", "Account", true, 86499);
        assertEquals("waiting", task.status());
        assertEquals(100, task.since());
        var overdue = next(task, "p", "Account", true, 86500);
        assertEquals("reminder", overdue.status());
        assertEquals(1, next(overdue, "p", "Account", true, 86501).reminders());
        assertEquals(2, next(overdue, "p", "Account", true, 172900).reminders());
    }

    @Test
    void recurrenceStartsANewPeriod() {
        for (var status : List.of("resolved", "changed")) {
            var closed = new ObservationStore.Case("p", "Old", 1, status, 5, 2);
            var current = next(closed, "p", "New", false, 200000);
            assertEquals(0, current.reminders());
            assertEquals(200000, current.since());
            assertEquals("New", current.label());
        }
    }

    @Test
    void duplicateDelegationsIgnoreConjunctionOrderButRespectPathDirectionAndScope() {
        var scope = Map.of("keyword", "x");
        var path = Map.of("path", List.of("customer", "owner"));
        var a = fingerprint("root", scope, List.of(path, Map.of("op", "in", "value", "a,b")));
        assertEquals(
                a, fingerprint("root", scope, List.of(Map.of("op", "in", "value", "b， a"), path)));
        assertNotEquals(
                a,
                fingerprint(
                        "root",
                        scope,
                        List.of(
                                Map.of("path", List.of("owner", "customer")),
                                Map.of("op", "in", "value", "a,b"))));
        assertNotEquals(
                a,
                fingerprint(
                        "root",
                        Map.of("keyword", "y"),
                        List.of(path, Map.of("op", "in", "value", "a,b"))));
    }

    @Test
    void onlyAValidWatchCanAuthorizeReview() {
        for (var state :
                List.of("paused", "expired", "cancelled", "active", "exhausted", "blocked")) {
            for (int ttl : List.of(-60, 60)) {
                var job =
                        new ObservationStore.Job(
                                "id",
                                "watch",
                                null,
                                state,
                                1,
                                1,
                                0,
                                null,
                                null,
                                Instant.now().plusSeconds(ttl),
                                null,
                                List.of(),
                                Set.of());
                assertEquals(
                        ttl > 0 && Set.of("active", "exhausted").contains(state), job.reviewable());
            }
        }
    }
}

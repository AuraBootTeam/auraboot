package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.util.*;

class EntryInboxTest {
    @Test
    void onlyOtherPendingEntriesMayReachTheReviewQueue() {
        for (var state : List.of("PENDING", "DRAFT", "POSTED", "REJECTED", "APPROVED")) {
            var own = new ReportEntries.Item(UUID.randomUUID(), 1, state, true, null);
            var other = new ReportEntries.Item(UUID.randomUUID(), 1, state, false, null);
            assertFalse(EntryInbox.eligible(true, "2027-01", own, null));
            assertEquals(
                    state.equals("PENDING"), EntryInbox.eligible(true, "2027-01", other, null));
            assertFalse(EntryInbox.eligible(false, "2027-01", other, null));
            assertTrue(EntryInbox.eligible(false, "2027-01", own, null));
            assertFalse(EntryInbox.eligible(false, "2027", own, null));
        }
    }

    @Test
    void unsavedPeriodTasksRequireAnActiveAssignment() {
        assertFalse(EntryInbox.eligible(false, "2027", null, null));
        var assigned =
                new AnnualBudget.Panel(
                        null, "main", "amount", 2, true, false, 3, List.of(), List.of());
        assertTrue(EntryInbox.eligible(false, "2027", null, assigned));
        assertFalse(EntryInbox.eligible(true, "2027", null, assigned));
        assertTrue(EntryInbox.eligible(false, "2027-01", null, assigned));
        assertFalse(EntryInbox.eligible(false, "2027-01", null, null));
    }
}

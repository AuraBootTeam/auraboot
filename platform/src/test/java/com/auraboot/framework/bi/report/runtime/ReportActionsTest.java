package com.auraboot.framework.bi.report.runtime;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class ReportActionsTest {
    @Test
    void pageFiltersAreBoundedAndClosed() {
        ReportActions.checkPage("", "100%_", "impact");
        assertThrows(RunProtocol.Problem.class, () -> ReportActions.checkPage("", "", "all-tenants"));
        assertThrows(RunProtocol.Problem.class, () -> ReportActions.checkPage("x".repeat(129), "", ""));
        assertThrows(RunProtocol.Problem.class, () -> ReportActions.checkPage("", "x".repeat(257), ""));
    }

    @Test
    void followUpIdentityIsStableAndScoped() {
        var key = ReportActions.taskKey(1, 2, 3, "orders", "record");
        assertEquals(key, ReportActions.taskKey(1, 2, 3, "orders", "record"));
        assertNotEquals(key, ReportActions.taskKey(4, 2, 3, "orders", "record"));
        assertNotEquals(key, ReportActions.taskKey(1, 4, 3, "orders", "record"));
        assertNotEquals(key, ReportActions.taskKey(1, 2, 4, "orders", "record"));
        assertNotEquals(key, ReportActions.taskKey(1, 2, 3, "customers", "record"));
        assertNotEquals(key, ReportActions.taskKey(1, 2, 3, "orders", "other"));
        assertFalse(key.contains("record"));
    }
}

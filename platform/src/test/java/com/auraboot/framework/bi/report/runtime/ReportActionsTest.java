package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

class ReportActionsTest {
    @Test
    void exclusionPreservesExactAmountsAndNullSemantics() {
        var values =
                List.<Map<String, Object>>of(
                        Map.of("n", "9007199254740993.12"), Map.of("n", "-0.04"), Map.of());
        assertEquals(
                new BigDecimal("9007199254740993.08"), SharedDatasets.measure(values, "n", "sum"));
        assertEquals(
                new BigDecimal("4503599627370496.54"), SharedDatasets.measure(values, "n", "avg"));
        assertEquals(new BigDecimal("-0.04"), SharedDatasets.measure(values, "n", "min"));
        assertEquals(
                new BigDecimal("9007199254740993.12"), SharedDatasets.measure(values, "n", "max"));
        assertEquals(BigDecimal.valueOf(3), SharedDatasets.measure(values, "", "countRows"));
        assertEquals(BigDecimal.valueOf(2), SharedDatasets.measure(values, "n", "count"));
        assertNull(SharedDatasets.measure(List.of(), "n", "avg"));
        assertThrows(
                RunProtocol.Problem.class, () -> SharedDatasets.measure(values, "n", "unknown"));
    }

    @Test
    void pageFiltersAreBoundedAndClosed() {
        ReportActions.checkPage("", "100%_", "impact");
        assertThrows(
                RunProtocol.Problem.class, () -> ReportActions.checkPage("", "", "all-tenants"));
        assertThrows(
                RunProtocol.Problem.class, () -> ReportActions.checkPage("x".repeat(129), "", ""));
        assertThrows(
                RunProtocol.Problem.class, () -> ReportActions.checkPage("", "x".repeat(257), ""));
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

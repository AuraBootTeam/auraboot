package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class AnalysisDraftsTest {
    @Test
    void restrictsRequestsToOneExplicitRole() {
        assertTrue(AnalysisDrafts.validTarget("财务复核"));
        assertTrue(AnalysisDrafts.validTarget("finance_review"));
        assertFalse(AnalysisDrafts.validTarget(null));
        for (var invalid : new String[]{" ", "*", "one,two", "@team:abc", "x".repeat(129)}) {
            assertFalse(AnalysisDrafts.validTarget(invalid));
        }
    }
}

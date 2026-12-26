package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.*;
import java.util.*;

class TemplateControlTest {
    @Test
    void controlsBeyondFirstTwenty() {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int i = 1; i <= 25; i++) {
            var row = new SharedRow();
            var weighted = new SharedRow.Part("weighted");
            weighted.observe(i == 25 ? -10 : 10, i == 25 ? 24 : 1);
            var closing = new SharedRow.Part("closing");
            closing.observe(i, i >= 24 ? "2026-05-01" : "2026-04-30");
            row.bind("cost", weighted, false);
            row.bind("balance", closing, false);
            if (i > 1) row.put("net", i == 25 ? -23 : 1);
            rows.add(row);
        }
        assertEquals(BigDecimal.ZERO, TemplateControl.fold(rows, "cost", "sum"));
        assertEquals(new BigDecimal(49), TemplateControl.fold(rows, "balance", "sum"));
        assertEquals(BigDecimal.ZERO, TemplateControl.fold(rows, "net", "avg"));
        assertNull(TemplateControl.fold(rows, "missing", "min"));
        assertThrows(RuntimeException.class, () -> TemplateControl.fold(rows, "net", "median"));
    }
}

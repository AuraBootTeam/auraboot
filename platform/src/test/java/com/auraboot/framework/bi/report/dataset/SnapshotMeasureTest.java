package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.math.*;
import java.util.*;

class SnapshotMeasureTest {
    @Test
    void combinesNumeratorsAndWeights() {
        var a = new SharedRow.Part("weighted");
        a.observe(null, 1);
        a.observe(10, null);
        a.observe(80, 0);
        assertNull(a.value());
        a.observe(10, 1);
        a.observe(20, 2);
        var b = new SharedRow.Part("weighted");
        b.observe(70, 7);
        a.merge(b);
        assertEquals(new BigDecimal("54"), a.value());
    }

    @Test
    void compareDatesAndKeepAllRowsOnWinningDay() throws Exception {
        for (var op : List.of("opening", "closing")) {
            var a = new SharedRow.Part(op);
            a.observe(null, "2024-12-31");
            a.observe(888, null);
            assertNull(a.value());
            a.observe(1, "2026-01-01");
            a.observe(5, "2025-12-31");
            var row = new SharedRow();
            row.bind("x", a, false);
            var table =
                    new Preparation.Table(
                            List.of(
                                    new ObjectMapper()
                                            .readTree("{\"id\":\"x\",\"type\":\"decimal\"}")),
                            List.of("x"),
                            List.of(row));
            var wire = PreparationExchange.Wire.pack(table);
            var b = new SharedRow.Part(op);
            b.observe(3, "2026-01-01");
            b.observe(9, "2025-12-31");
            b.merge(((SharedRow) wire.unpack().rows().getFirst()).parts.get("x"));
            assertEquals(BigDecimal.valueOf(op.equals("opening") ? 14 : 4), b.value());
        }
    }

    @Test
    void spillPreservesBasisAndAmounts() {
        try (var store = new PartialStore("closing", 1250)) {
            for (int i = 0; i < 2500; i++) {
                var a = new SharedRow.Part("closing");
                a.observe(i < 1250 ? 10 : 20, i < 1250 ? "2026-02-01" : "2026-01-01");
                store.add(BigInteger.valueOf(i % 1250), a);
            }
            assertEquals(BigDecimal.TEN, store.finish().get(BigInteger.ZERO).value());
            assertTrue(store.runs() >= 2);
        }
    }
}

package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.meta.dto.NamedQueryPartials;

import org.junit.jupiter.api.Test;

import java.math.*;
import java.util.*;

class ScaledGroupTest {
    @Test
    void spillsRetainWeightedStateAndOrder() {
        try (var store = new PartialStore("avg", 1250)) {
            for (int i = 0; i < 3750; i++) {
                var state = new SharedRow.Part("avg");
                state.add(i < 1250 ? 100 : 0);
                if (i < 1250) state.add(20);
                store.add(BigInteger.valueOf(i % 1250), state);
            }
            var result = store.finish();
            assertEquals(3, store.runs());
            assertTrue(store.bytes() > 0);
            assertEquals(1250, result.size());
            int i = 0;
            for (var entry : result.entrySet()) {
                assertEquals(BigInteger.valueOf(i++), entry.getKey());
                assertEquals(BigDecimal.valueOf(30), entry.getValue().value());
            }
        }
    }

    @Test
    void globalBudgetCoversRuns() {
        try (var store = new PartialStore("count", 1024)) {
            for (int i = 0; i <= 1024; i++)
                store.add(BigInteger.valueOf(i), new SharedRow.Part("count"));
            assertThrows(com.auraboot.framework.exception.BusinessException.class, store::finish);
        }
    }

    @Test
    void projectionIsClosed() {
        var plan = new NamedQueryPartials("seq", "bucket", "amount");
        assertThrows(
                IllegalArgumentException.class,
                () -> plan.wrap("select 1", List.of("seq", "bucket", "salary")));
        assertThrows(
                RuntimeException.class,
                () ->
                        new NamedQueryPartials("seq", "bad name", "amount")
                                .wrap("select 1", List.of("seq", "bad name", "amount")));
    }
}

package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class SharedRowTest {
    final ObjectMapper json = new ObjectMapper();

    BigDecimal roll(SharedRow... rows) {
        var m =
                json.createObjectNode()
                        .put("id", "total")
                        .put("kind", "aggregate")
                        .put("field", "v")
                        .put("op", "sum");
        var bucket = new DatasetReducer.Bucket(List.of(m));
        for (var r : rows) {
            var copy = SharedRow.projection(r);
            copy.putAll(r);
            bucket.add(copy);
        }
        return bucket.finish().get("total");
    }

    SharedRow row(String op, Object... values) {
        var p = new SharedRow.Part(op);
        for (var v : values) p.add(v);
        var row = new SharedRow();
        row.bind("v", p, false);
        return row;
    }

    SharedRow ratio(int a, int b) {
        var row = new SharedRow();
        row.put("a", a);
        row.put("b", b);
        row.ratio("v", "a", "b");
        return row;
    }

    @Test
    void recomputesInsteadOfAddingOrAveragingPercentages() {
        assertEquals(new BigDecimal("0.5"), roll(ratio(6, 30), ratio(44, 70)));
        assertNull(roll(ratio(1, 0)));
        assertNull(roll(ratio(1, 1), ratio(1, -1)));
    }

    @Test
    void distinctKeysAreMergedAndNeverSerialized() throws Exception {
        var a = row("distinct", "private", "private", null);
        assertEquals(new BigDecimal(2), roll(a, row("distinct", "other", "private")));
        assertEquals("{\"v\":1}", json.writeValueAsString(a));
    }

    @Test
    void recomputesWeightedAverageAndExtrema() {
        assertEquals(new BigDecimal(10), roll(row("avg", 1, 3, null), row("avg", 26)));
        assertEquals(new BigDecimal(1), roll(row("min", 1, 3), row("min", 26)));
        assertEquals(new BigDecimal(26), roll(row("max", 1, 3), row("max", 26)));
    }
}

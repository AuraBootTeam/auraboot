package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class ChartProjectionTest {
    private final ObjectMapper json = new ObjectMapper();

    private ChartProjection projection(String op) {
        var spec = json.createObjectNode().put("aggregate", op).put("field", "amount");
        spec.putArray("levels").add("region").add("team");
        var ds = json.createObjectNode();
        ds.putArray("fields").addObject().put("id", "region").put("label", "区域");
        return new ChartProjection(spec, ds);
    }

    @Test
    void projectionKeepsWeightedNumeratorsWithoutDetail() {
        var p = projection("avg");
        p.accept(
                Map.of("region", "East", "team", "Stores", "amount", "0.1", "private", "redacted"));
        p.accept(Map.of("region", "East", "team", "Stores", "amount", "0.2"));
        p.accept(Map.of("region", "East", "team", "Stores"));
        p.accept(Map.of("region", "West", "team", "Stores", "amount", "4.5"));
        var result = p.result();
        assertEquals(2, result.leaves().size());
        assertEquals(
                new ChartProjection.Leaf(List.of("East", "Stores"), 2, "0.3"),
                result.leaves().getFirst());
        assertFalse(result.toString().contains("redacted"));
    }

    @Test
    void negativesNullsAndRowCount() {
        for (var e : Map.of("sum", "-9", "count", "3", "min", "-7", "max", "-2").entrySet()) {
            var p = projection(e.getKey());
            p.accept(Map.of());
            p.accept(Map.of("amount", -7));
            p.accept(Map.of("amount", -2));
            assertEquals(e.getValue(), p.result().leaves().getFirst().value());
        }
    }

    @Test
    void noSilentTruncation() {
        var p = projection("count");
        for (int i = 0; i < 1000; i++) p.accept(Map.of("region", i));
        assertThrows(BusinessException.class, () -> p.accept(Map.of("region", 1000)));
        assertThrows(
                BusinessException.class,
                () -> projection("sum").accept(Map.of("region", "a".repeat(2001))));
    }
}

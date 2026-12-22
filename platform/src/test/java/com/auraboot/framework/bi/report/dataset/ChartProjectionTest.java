package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class ChartProjectionTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void splitsDirectedEndpointsWithinOneBusinessKey() {
        var spec =
                json.createObjectNode()
                        .put("mark", "flow")
                        .put("aggregate", "sum")
                        .put("field", "amount");
        spec.putArray("levels").add("city");
        spec.putObject("channels")
                .put("x", "lon")
                .put("toX", "dest")
                .put("y", "lat")
                .put("toY", "lat");
        var ds = json.createObjectNode();
        ds.putArray("fields").addObject().put("id", "city").put("label", "City");
        var chart = new ChartProjection(spec, ds);
        for (var x : List.of("1", "1.00", "3", "200"))
            chart.accept(Map.of("city", "A", "lon", x, "dest", 4, "lat", 2, "amount", "1.25"));
        chart.accept(Map.of("city", "A", "dest", 4, "lat", 2, "amount", 2));
        var leaves = chart.result().leaves();
        assertEquals(4, leaves.size());
        assertEquals("2.50", leaves.getFirst().value());
        assertEquals(2, leaves.getFirst().count());
        assertFalse(leaves.getLast().channels().containsKey("x"));
        assertTrue(leaves.stream().allMatch(l -> l.path().equals(List.of("A"))));
    }

    @Test
    void auxiliaryChannelsPreserveMissingSamplesAndRouteOrder() {
        var spec = json.createObjectNode().put("aggregate", "sum").put("field", "amount");
        spec.putArray("levels").add("city");
        spec.putObject("channels").put("x", "sales").put("order", "seq");
        var ds = json.createObjectNode();
        ds.putArray("fields").addObject().put("id", "city").put("label", "City");
        var chart = new ChartProjection(spec, ds);
        chart.accept(Map.of("city", "A", "amount", 3, "sales", 10, "seq", 4));
        chart.accept(Map.of("city", "A", "amount", 4, "seq", 2));
        var leaf = chart.result().leaves().getFirst();
        assertEquals(new ChartProjection.Stat("10", 1), leaf.channels().get("x"));
        assertEquals(new ChartProjection.Stat("2", 2), leaf.channels().get("order"));
        assertEquals("7", leaf.value());
    }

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

    @Test
    void pivotTupleFollowsCompiledRelationsOnly() throws Exception {
        var doc =
                json.readTree(
                        getClass()
                                .getResourceAsStream("/report/v2.1/reconciliation.cellgrid.json"));
        var keys = ChartProjection.bindings(ReportCompiler.compile(doc));
        assertEquals(Set.of("sales", "orders", "receipts"), keys.keySet());
        var levels = List.of("sellerId", "regionId", "receiptId");
        assertEquals(List.of(1, 0), ChartProjection.positions(levels, keys.get("receipts")));
        assertTrue(ChartProjection.positions(List.of("regionId"), keys.get("receipts")).isEmpty());
        assertTrue(ChartProjection.positions(levels, keys.get("unknown")).isEmpty());
        assertTrue(
                ChartProjection.positions(
                                List.of("sellerId", "regionId", "sellerId"), keys.get("orders"))
                        .isEmpty());
    }
}

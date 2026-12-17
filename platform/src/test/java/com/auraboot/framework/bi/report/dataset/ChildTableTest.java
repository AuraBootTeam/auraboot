package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class ChildTableTest {
    private JsonNode load(String name) throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/" + name + ".json")) {
            return new ObjectMapper().readTree(in);
        }
    }

    @Test
    void enforcesRegionAndSellerAndRejectsMismatchedSource() throws Exception {
        var root = load("reconciliation.cellgrid");
        var doc = load("orderList.block");
        var content = root.at("/layout/cells").findParent("reportCode");
        var rel = root.at("/layout/analytics/relations/0");
        var ds = root.at("/datasets/1");
        List<Map<String, Object>> rows =
                List.of(
                        Map.of(
                                "regionId",
                                "R1",
                                "sellerId",
                                "S1",
                                "orderId",
                                "O1",
                                "amount",
                                new BigDecimal("125")),
                        Map.of(
                                "regionId",
                                "R2",
                                "sellerId",
                                "S1",
                                "orderId",
                                "O2",
                                "amount",
                                new BigDecimal("900")),
                        Map.of(
                                "regionId",
                                "R1",
                                "sellerId",
                                "S1",
                                "orderId",
                                "O3",
                                "amount",
                                new BigDecimal("200")));
        Map<String, Object> params =
                Map.of("period", Map.of("start", "2026-09-01", "end", "2026-11-30"));
        var table = ChildTable.project(doc, content, rel, ds, rows, params);
        assertEquals(
                "O1 · 125\nO3 · 200\n订单 Σ 325",
                table.render(Map.of("regionId", "R1", "sellerId", "S1")));
        assertEquals("", table.render(Map.of("regionId", "R1", "sellerId", "S2")));
        ((ObjectNode) doc.at("/datasets/0/source")).put("queryCode", "other");
        assertThrows(
                BusinessException.class,
                () -> ChildTable.project(doc, content, rel, ds, rows, params));
    }
}

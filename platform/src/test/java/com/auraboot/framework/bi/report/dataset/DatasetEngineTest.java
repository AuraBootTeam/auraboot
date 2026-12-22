package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;

import java.io.IOException;
import java.math.BigDecimal;
import java.util.*;

class DatasetEngineTest {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final List<String> GRAIN = List.of("regionId", "sellerId", "month");
    private static final Map<String, Object> SALE =
            Map.of("regionId", "R1", "sellerId", "S01", "month", "Sep", "actual", 125);

    private JsonNode report() throws IOException {
        try (var in = getClass().getResourceAsStream("/report/v2.1/reconciliation.cellgrid.json")) {
            return JSON.readTree(in);
        }
    }

    private DatasetReducer reducer() throws IOException {
        return new DatasetReducer(ReportCompiler.compile(report()), 10);
    }

    @Test
    void groupsEachSiblingOnlyOnce() throws Exception {
        var reducer = reducer();
        reducer.accept("sales", GRAIN, SALE);
        reducer.accept(
                "sales",
                GRAIN,
                Map.of("regionId", "R1", "sellerId", "S01", "month", "Oct", "actual", 200));
        for (int i = 1; i <= 2; i++) {
            reducer.accept(
                    "orders",
                    List.of("orderId"),
                    Map.of(
                            "regionId",
                            "R1",
                            "sellerId",
                            "S01",
                            "orderId",
                            "O" + i,
                            "amount",
                            i == 1 ? 125 : 200));
            reducer.accept(
                    "receipts",
                    List.of("receiptId"),
                    Map.of(
                            "regionId",
                            "R1",
                            "sellerId",
                            "S01",
                            "receiptId",
                            "P" + i,
                            "paid",
                            i == 1 ? 100 : 150));
        }
        var result = reducer.finish();
        assertEquals(1, result.groups().size());
        assertEquals(new BigDecimal("325"), result.groups().getFirst().values().get("amount"));
        assertEquals(new BigDecimal("75"), result.totals().get("cell/balance"));
        assertEquals(result.totals(), result.groups().getFirst().values());
        var cell = new LinkedHashMap<String, BigDecimal>();
        reducer.calculateCell("sales", List.of("sellerId", "regionId"), List.of("S01", "R1"), cell);
        assertEquals(new BigDecimal("325"), cell.get("amount"));
        assertEquals(new BigDecimal("250"), cell.get("paid"));
        cell.clear();
        reducer.calculateCell("sales", List.of(), List.of(), cell);
        assertEquals(new BigDecimal("325"), cell.get("amount"));
        cell.clear();
        reducer.calculateCell("sales", GRAIN, List.of("R1", "S01", "Sep"), cell);
        assertFalse(cell.containsKey("amount"));
    }

    @Test
    void rejectsDuplicateGrain() throws Exception {
        var r = reducer();
        r.accept("sales", GRAIN, SALE);
        assertThrows(BusinessException.class, () -> r.accept("sales", GRAIN, SALE));
    }

    @Test
    void rejectsOrphans() throws Exception {
        var r = reducer();
        assertThrows(
                BusinessException.class,
                () ->
                        r.accept(
                                "orders",
                                List.of("orderId"),
                                Map.of(
                                        "orderId",
                                        "O1",
                                        "regionId",
                                        "R1",
                                        "sellerId",
                                        "S01",
                                        "amount",
                                        42)));
    }

    @Test
    void distinguishesMissingAndZero() throws Exception {
        var d = report();
        ((ObjectNode) d.at("/layout/analytics/relations/0")).put("empty", "null");
        var r = new DatasetReducer(ReportCompiler.compile(d), 10);
        r.accept("sales", GRAIN, SALE);
        var group = r.finish().groups().getFirst().values();
        assertNull(group.get("amount"));
        assertEquals(BigDecimal.ZERO, group.get("paid"));
        assertNull(group.get("cell/balance"));
    }

    @Test
    void onlyAllowsAuthorizedProjection() throws Exception {
        var rollup = new NamedQueryRollup(List.of("region"), List.of("amount"));
        var fields = Set.of("region", "amount");
        assertThrows(
                AccessDeniedException.class, () -> rollup.wrap("scoped", fields, Set.of("amount")));
        assertThrows(
                AccessDeniedException.class,
                () -> rollup.wrap("scoped", Set.of("region"), Set.of()));
        var incoming =
                JSON.readValue(
                        "{\"reportRollup\":{\"dimensions\":[\"region\"],\"amounts\":[\"amount\"]}}",
                        NamedQueryTestRequest.class);
        assertNull(incoming.getReportRollup());
    }

    @Test
    void pagesAreBoundedAndCounted() {
        var ids = new ArrayList<>();
        long total =
                DatasetReader.pages(
                        p ->
                                new PaginationResult<>(
                                        p == 1
                                                ? List.of(Map.of("id", 1), Map.of("id", 2))
                                                : List.of(Map.of("id", 3)),
                                        3L,
                                        p,
                                        2),
                        3,
                        row -> ids.add(row.get("id")));
        assertEquals(3, total);
        assertEquals(List.of(1, 2, 3), ids);
    }

    @Test
    void rejectsTruncationAndChangingTotals() {
        assertThrows(
                BusinessException.class,
                () ->
                        DatasetReader.pages(
                                p -> new PaginationResult<>(List.of(Map.of("id", 1)), 2L, p, 2),
                                3,
                                r -> fail()));
        assertThrows(
                BusinessException.class,
                () ->
                        DatasetReader.pages(
                                p -> new PaginationResult<>(List.of(Map.of("id", 1)), 5000L, p, 1),
                                1000,
                                r -> fail()));
        assertThrows(
                BusinessException.class,
                () ->
                        DatasetReader.pages(
                                p -> new PaginationResult<>(List.of(Map.of("id", p)), p + 1L, p, 1),
                                3,
                                r -> {}));
    }

    @Test
    void rejectsUnknownParamsAndInvertedRange() throws Exception {
        var defs = report().path("parameters");
        var range = JSON.readTree("{\"start\":\"2026-11-30\",\"end\":\"2026-09-01\"}");
        assertThrows(BusinessException.class, () -> parameters(defs, Map.of("period", range)));
        assertThrows(BusinessException.class, () -> parameters(defs, Map.of("tenantId", range)));
        assertThrows(
                BusinessException.class,
                () -> parameters(defs, Map.of("region", JSON.valueToTree("unknown"))));
    }

    @Test
    void groupLimitCannotPublishPartialResults() throws Exception {
        var r = new DatasetReducer(ReportCompiler.compile(report()), 1);
        r.accept("sales", GRAIN, SALE);
        assertThrows(
                BusinessException.class,
                () ->
                        r.accept(
                                "sales",
                                GRAIN,
                                Map.of(
                                        "regionId",
                                        "R1",
                                        "sellerId",
                                        "S02",
                                        "month",
                                        "Sep",
                                        "actual",
                                        22)));
    }

    @Test
    void exactLevelsReplaceLeafSumsWithoutChangingDetailMeasures() throws Exception {
        var r = reducer();
        r.accept("sales", GRAIN, SALE);
        r.accept(
                "sales",
                GRAIN,
                Map.of("regionId", "R1", "sellerId", "S01", "month", "Oct", "actual", 75));
        r.exact(
                "sales",
                Map.of("actual", BigDecimal.valueOf(100)),
                Map.of(List.of("R1", "S01"), Map.of("actual", BigDecimal.valueOf(100))));
        var result = r.finish();
        assertEquals(BigDecimal.valueOf(100), result.totals().get("actual"));
        assertEquals(BigDecimal.valueOf(100), result.groups().getFirst().values().get("actual"));
        assertEquals(BigDecimal.ZERO, result.groups().getFirst().values().get("paid"));
    }

    @Test
    void incompleteExactLevelsCannotPublishTotals() throws Exception {
        var r = reducer();
        r.accept("sales", GRAIN, SALE);
        var error =
                assertThrows(
                        BusinessException.class,
                        () -> r.exact("sales", Map.of("actual", BigDecimal.ONE), Map.of()));
        assertTrue(error.getMessage().contains("METRIC_GROUP_MISMATCH"));
    }
}

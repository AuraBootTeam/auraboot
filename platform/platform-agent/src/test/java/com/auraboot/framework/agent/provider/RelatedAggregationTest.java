package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;
import com.auraboot.framework.meta.dto.AggregateQueryResponse;
import com.auraboot.framework.meta.service.AggregateQueryService;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class RelatedAggregationTest {
    private final RelatedSetQuery lists = mock(RelatedSetQuery.class);
    private final AggregateQueryService queries = mock(AggregateQueryService.class);
    private final Node root = new Node("item", "Item", "title", Set.of("pid", "title", "price", "item_currency_code"),
            Map.of("price", new DslToolProvider.FieldSchemaInfo("money", false, false, Map.of(), null, "Price"),
                    "item_currency_code", new DslToolProvider.FieldSchemaInfo("string", false, false, Map.of(), null, "Currency")));
    private final List<Map<String, Object>> roots = List.of(Map.of("pid", "a", "title", "A"), Map.of("pid", "b", "title", "B"));

    @Test void mergesNumeratorsInsteadOfAveragingAveragesAndKeepsExactOrdering() {
        var total = new RelatedAggregation.Total();
        total.add("avg", 2, BigDecimal.valueOf(40));
        total.add("avg", 1, BigDecimal.valueOf(10));
        assertEquals("16.66666667", total.finish("avg").display());
        assertTrue(RelatedAggregation.keep(total.finish("avg"), "lt",
                new RelatedAggregation.Cell(new BigDecimal("16.66666667"), 1)));
        assertEquals("0", new RelatedAggregation.Total().finish("count").display());
        assertNull(new RelatedAggregation.Total().finish("sum"));
        assertFalse(RelatedAggregation.keep(null, "lt", total.finish("avg")));
    }

    @Test void currenciesMissingValuesAndOffScopeKeysCannotBecomeTotals() {
        var first = value("a", "CNY", 1);
        for (var second : List.of(value("b", "USD", 1), value("b", "CNY", 0),
                value("outside", "CNY", 1), first)) {
            assertThrows(IllegalArgumentException.class, () -> compute(List.of(first, second), "Price"));
        }
        var result = compute(List.of(first, value("b", "CNY", 1)), "Price");
        assertEquals(List.of(Map.of("group", "合计", "values", List.of("60"))), result.get("rows"));
    }

    @Test void splitNeverAddsCurrenciesAndConversionUsesTheVerifiedRateForEachCurrency() {
        when(lists.route(1L, root, List.of())).thenReturn(new RelatedSetQuery.Route(List.of(root), List.of(), null));
        var response = new AggregateQueryResponse();
        response.setRows(List.of(value("a", "CNY", 1), value("b", "USD", 1)));
        when(queries.execute(any())).thenReturn(response);
        var metrics = List.of(Map.of("path", List.of(), "op", "sum", "field", "Price"));
        var split = new RelatedAggregation(lists, queries, 1L, root, roots)
                .execute(Map.of("groupBy", "all", "metrics", metrics, "currency", "split"), Map.of());
        assertEquals(List.of(Map.of("group", "CNY", "values", List.of("30")),
                Map.of("group", "USD", "values", List.of("30"))), split.get("rows"));
        var date = java.time.LocalDate.of(2025, 2, 1);
        when(lists.quote("USD", "CNY", date)).thenReturn(new MetricExchange.Quote(new BigDecimal("7.25"), date));
        when(lists.quote("CNY", "CNY", date)).thenReturn(new MetricExchange.Quote(BigDecimal.ONE, date));
        var total = new RelatedAggregation(lists, queries, 1L, root, roots)
                .execute(Map.of("groupBy", "all", "metrics", metrics, "currency", "CNY", "rateDate", date.toString()), Map.of());
        assertEquals(List.of(Map.of("group", "合计", "values", List.of("247.5"))), total.get("rows"));
        assertTrue(total.get("conditions").toString().contains("7.25"));
    }

    @Test void optionalBlankCountAndSumShareOneReadWithoutDroppingTheMoneyField() {
        when(lists.route(1L, root, List.of())).thenReturn(new RelatedSetQuery.Route(List.of(root), List.of(), null));
        var response = new AggregateQueryResponse();
        response.setRows(List.of(Map.of("pid", "a", "item_currency_code", "CNY", "fact_count", 1L,
                "known_1", 1L, "value_1", new BigDecimal("4.20"))));
        when(queries.execute(any())).thenReturn(response);
        var result = new RelatedAggregation(lists, queries, 1L, root, roots)
                .execute(Map.of("groupBy", "all", "metrics", List.of(
                        Map.of("path", List.of(), "op", "count", "field", ""),
                        Map.of("path", List.of(), "op", "sum", "field", "Price", "alias", "externalAlias"))), Map.of());
        assertEquals(List.of(Map.of("group", "合计", "values", List.of("1", "4.2"))), result.get("rows"));
        assertFalse(result.toString().contains("externalAlias"));
        verify(queries).execute(argThat(q -> q.getMetrics().size() == 3
                && q.getMetrics().stream().noneMatch(m -> "externalAlias".equals(m.getAlias()))));
    }

    @Test void groupFieldAcceptsOnlyUniqueVisibleObjectQualifiedNames() {
        assertEquals("price", RelatedAggregation.groupField(root, "ItemPrice"));
        assertThrows(IllegalArgumentException.class, () -> RelatedAggregation.groupField(root, "OtherPrice"));
        var ambiguous = new Node("item", "Item", "title", Set.of("price", "other"),
                Map.of("price", root.fields().get("price"), "other",
                        new DslToolProvider.FieldSchemaInfo("string", false, false, Map.of(), null, "ItemPrice")));
        assertThrows(IllegalArgumentException.class, () -> RelatedAggregation.groupField(ambiguous, "ItemPrice"));
    }

    @Test void hiddenMeasureStopsBeforeAggregateExecution() {
        assertThrows(IllegalArgumentException.class, () -> compute(List.of(), "Hidden cost"));
        verifyNoInteractions(queries);
    }

    private Map<String, Object> value(String pid, String currency, long known) {
        return Map.of("pid", pid, "item_currency_code", currency, "fact_count", 1L,
                "known_0", known, "value_0", new BigDecimal("30.00"));
    }

    private Map<String, Object> compute(List<Map<String, Object>> rows, String label) {
        when(lists.route(1L, root, List.of())).thenReturn(new RelatedSetQuery.Route(List.of(root), List.of(), null));
        var response = new AggregateQueryResponse();
        response.setRows(rows);
        when(queries.execute(any())).thenReturn(response);
        return new RelatedAggregation(lists, queries, 1L, root, roots)
                .execute(Map.of("groupBy", "all", "metrics", List.of(Map.of("path", List.of(), "op", "sum", "field", label))), Map.of());
    }
}

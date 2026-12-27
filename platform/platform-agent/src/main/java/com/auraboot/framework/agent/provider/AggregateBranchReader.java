package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedAggregation.Measure;
import com.auraboot.framework.agent.provider.RelatedAggregation.Total;
import com.auraboot.framework.meta.dto.AggregateQueryRequest;
import com.auraboot.framework.meta.dto.AggregateQueryRequest.FilterConfig;
import com.auraboot.framework.meta.dto.MetricConfig;
import com.auraboot.framework.meta.service.AggregateQueryService;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static com.auraboot.framework.agent.provider.RelatedAggregation.filter;
import static com.auraboot.framework.agent.provider.RelatedAggregation.number;
import static com.auraboot.framework.agent.provider.RelatedAggregation.title;
import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** Request-scoped database execution. Disjoint branches may share parent keys but never join facts. */
final class AggregateBranchReader {
    private final RelatedSetQuery lists;
    private final AggregateQueryService queries;
    private final Map<List<?>, Map<String, String>> ancestors = new HashMap<>();
    private int remaining;
    private String currency;

    AggregateBranchReader(RelatedSetQuery lists, AggregateQueryService queries, Map<String, String> groups) {
        this.lists = lists;
        this.queries = queries;
        this.remaining = 10000 - groups.size();
        ancestors.put(List.of(), groups);
    }

    String currency() {
        return currency;
    }

    private static MetricConfig metric(String op, String field, String alias) {
        var metric = new MetricConfig();
        metric.setField(field);
        metric.setAggregation(op);
        metric.setAlias(alias);
        return metric;
    }

    private Map<String, String> parents(Measure measure) {
        var keys = ancestors.get(List.of());
        var route = measure.route();
        for (int i = 0; i < route.edges().size() - 1; i++) {
            var prefix = measure.path().subList(0, i + 1);
            if (!ancestors.containsKey(prefix)) {
                var edge = route.edges().get(i);
                var children = lists.readLinked(edge.model(), edge.field(), keys.keySet(), remaining);
                remaining -= children.size();
                var mapped = new HashMap<String, String>();
                for (var child : children) {
                    String group = keys.get(child.get(edge.field()));
                    if (group == null || mapped.put((String) child.get("pid"), group) != null) {
                        throw unavailable();
                    }
                }
                ancestors.put(List.copyOf(prefix), mapped);
            }
            keys = ancestors.get(prefix);
        }
        return keys;
    }

    private record Branch(List<?> path, List<FilterConfig> filters) {}

    // A single grouped read supplies every measure on the same population.
    // Keep independent WHERE clauses and distinct child relationships separate.
    List<Map<String, Total>> calculate(List<Measure> measures) {
        var results = new ArrayList<Map<String, Total>>();
        var branches = new LinkedHashMap<Branch, List<Integer>>();
        for (int i = 0; i < measures.size(); i++) {
            var m = measures.get(i);
            results.add(new HashMap<>());
            branches.computeIfAbsent(new Branch(m.path(), m.filters()), k -> new ArrayList<>()).add(i);
        }
        for (var indices : branches.values()) {
            calculateBranch(indices, measures, results);
        }
        return results;
    }

    private void calculateBranch(List<Integer> indices, List<Measure> measures, List<Map<String, Total>> results) {
        var first = measures.get(indices.getFirst());
        var parents = parents(first);
        var route = first.route();
        String join = route.edges().isEmpty() ? "pid" : route.edges().getLast().field();
        var keys = new ArrayList<>(parents.keySet());
        var metrics = new ArrayList<MetricConfig>();
        metrics.add(metric("count_distinct", "pid", "fact_count"));
        String unitField = null;
        for (int i : indices) {
            var m = measures.get(i);
            if (m.unitField() != null) unitField = m.unitField();
            if ("count".equals(m.op())) {
                continue;
            }
            metrics.add(metric("count", m.field(), "known_" + i));
            metrics.add(metric("avg".equals(m.op()) ? "sum" : m.op(), m.field(), "value_" + i));
        }
        for (int start = 0; start < keys.size(); start += 500) {
            var batch = keys.subList(start, Math.min(start + 500, keys.size()));
            var request = new AggregateQueryRequest();
            request.setModelCode(route.nodes().getLast().model());
            var filters = new ArrayList<>(first.filters());
            filters.add(filter(join, "in", batch));
            request.setFilters(filters);
            request.setDimensions(unitField == null ? List.of(join) : List.of(join, unitField));
            request.setMetrics(metrics);
            // A valid batch yields at most one group per parent. Read one extra to detect overflow.
            request.setLimit(batch.size() + 1);
            var result = queries.execute(request);
            if (result == null || result.getRows() == null || result.getRows().size() > batch.size()) {
                throw unavailable();
            }
            var seen = new HashSet<String>();
            for (var row : result.getRows()) {
                if (!(row.get(join) instanceof String id) || !batch.contains(id) || !seen.add(id)) {
                    throw unavailable();
                }
                checkUnit(unitField, row);
                for (int i : indices) {
                    var total = results.get(i).computeIfAbsent(parents.get(id), ignored -> new Total());
                    merge(total, row, measures.get(i).op(), i);
                }
            }
        }
    }

    private void checkUnit(String unitField, Map<String, Object> row) {
        if (unitField == null) {
            return;
        }
        String unit = title(row.get(unitField));
        if (!unit.matches("[A-Z]{3}") || currency != null && !unit.equals(currency)) {
            throw unavailable();
        }
        currency = unit;
    }

    private static void merge(Total total, Map<String, Object> row, String op, int index) {
        BigDecimal size = number(row.get("fact_count"));
        boolean count = "count".equals(op);
        if (!count && number(row.get("known_" + index)).compareTo(size) != 0) {
            throw unavailable();
        }
        BigDecimal value = count ? size : number(row.get("value_" + index));
        total.add(op, size.longValueExact(), value);
    }
}

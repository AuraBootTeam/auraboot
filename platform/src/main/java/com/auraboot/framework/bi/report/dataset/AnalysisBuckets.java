package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/**
 * Transform authorized detail only. Keep original source keys until uniqueness is checked. A
 * remainder is a partition of facts, never a sum of the already aggregated group values.
 */
final class AnalysisBuckets {
    private final Map<String, Set<String>> include = new HashMap<>();
    private final Map<String, Map<String, String>> labels = new HashMap<>();
    private final Map<String, Set<String>> reserved = new HashMap<>();
    private final AnalysisOrder order;
    private final List<Map<String, Object>> rows = new ArrayList<>();

    AnalysisBuckets(JsonNode root) {
        order = AnalysisOrder.from(root);
        for (var rule : root.path("analysisBuckets")) {
            String field = rule.path("field").asText();
            if (!rule.has("label")) {
                var members = new HashSet<String>();
                rule.path("members").forEach(m -> members.add(m.asText()));
                check(include.put(field, members) == null, "DUPLICATE_SET");
                continue;
            }
            String label = rule.path("label").asText();
            var map = labels.computeIfAbsent(field, k -> new HashMap<>());
            reserved.computeIfAbsent(field, k -> new HashSet<>()).add(label);
            for (var member : rule.path("members"))
                check(map.putIfAbsent(member.asText(), label) == null, "OVERLAPPING_GROUPS");
        }
    }

    boolean add(Map<String, Object> original) {
        for (var set : include.entrySet())
            if (!set.getValue().contains(original.get(set.getKey()))) return false;
        var row = new LinkedHashMap<>(original);
        for (var entry : labels.entrySet()) {
            String field = entry.getKey();
            Object value = original.get(field);
            var label = entry.getValue().get(value);
            if (label != null) row.put(field, label);
            else check(!reserved.get(field).contains(value), "GROUP_LABEL_COLLISION");
        }
        rows.add(row);
        return true;
    }

    List<Map<String, Object>> finish(DatasetReducer reducer, String id) {
        if (order.remainder() == null) return rows;
        var groups = new LinkedHashMap<List<Object>, DatasetReducer.Bucket>();
        var metrics = reducer.measures(id);
        for (var row : rows) {
            var key = DatasetReducer.key(row, order.axes());
            check(!order.isRemainder(key), "REMAINDER_LABEL_COLLISION");
            groups.computeIfAbsent(key, k -> new DatasetReducer.Bucket(metrics)).add(row);
            check(groups.size() <= DatasetReader.GROUP_CAP, "GROUP_LIMIT");
        }
        if (groups.size() <= order.top()) return rows;
        var values = new LinkedHashMap<List<Object>, Map<String, BigDecimal>>();
        groups.forEach(
                (key, bucket) -> {
                    var result = bucket.finish();
                    reducer.calculate(result, false);
                    values.put(key, result);
                });
        var kept = new HashSet<>(order.select(values.keySet(), values));
        for (var row : rows)
            if (!kept.contains(DatasetReducer.key(row, order.axes())))
                for (var field : order.axes()) row.put(field, order.remainder());
        return rows;
    }
}

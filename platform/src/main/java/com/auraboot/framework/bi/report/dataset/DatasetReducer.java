package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.math.MathContext;
import java.util.*;

/** Independent hash indexes prevent sibling detail joins from multiplying facts. */
final class DatasetReducer {
    record Group(List<Object> key, Map<String, BigDecimal> values) {}

    record Result(Map<String, BigDecimal> totals, List<Group> groups) {}

    private static final class State {
        BigDecimal sum = BigDecimal.ZERO, min, max;
        long count;

        void add(Object value, String op) {
            if (value == null) return;
            count++;
            if ("count".equals(op)) return;
            var n = (BigDecimal) typed(value, "decimal");
            sum = sum.add(n);
            min = min == null ? n : min.min(n);
            max = max == null ? n : max.max(n);
        }

        BigDecimal result(String op) {
            return switch (op) {
                case "count" -> BigDecimal.valueOf(count);
                case "min" -> min;
                case "max" -> max;
                case "avg" ->
                        count == 0
                                ? null
                                : sum.divide(BigDecimal.valueOf(count), MathContext.DECIMAL128);
                default -> sum;
            };
        }
    }

    static final class Bucket {
        final List<JsonNode> measures;
        final Map<String, State> states = new LinkedHashMap<>();
        long rows;
        Map<String, BigDecimal> exact;

        Bucket(List<JsonNode> measures) {
            this.measures = measures;
            for (var m : measures) states.put(m.path("id").asText(), new State());
        }

        void add(Map<String, Object> row) {
            rows++;
            for (var m : measures) {
                String id = m.path("id").asText();
                Object value =
                        switch (m.path("kind").asText()) {
                            case "metric" -> row.get(id);
                            case "countRows" -> 1;
                            default -> row.get(m.path("field").asText());
                        };
                states.get(id).add(value, operation(m));
            }
        }

        String operation(JsonNode m) {
            return "countRows".equals(m.path("kind").asText())
                    ? "count"
                    : m.path("op").asText("sum");
        }

        Map<String, BigDecimal> finish() {
            if (exact != null) return new LinkedHashMap<>(exact);
            var out = new LinkedHashMap<String, BigDecimal>();
            for (var m : measures) {
                String id = m.path("id").asText();
                out.put(id, states.get(id).result(operation(m)));
            }
            return out;
        }
    }

    private final Map<String, List<JsonNode>> metrics = new LinkedHashMap<>();
    private final Map<String, Bucket> totals = new LinkedHashMap<>();
    private final Map<String, Map<List<Object>, Bucket>> index = new LinkedHashMap<>();
    private final Map<String, JsonNode> relations = new LinkedHashMap<>();
    private final Map<String, Set<List<Object>>> grains = new HashMap<>();
    private final List<JsonNode> cells = new ArrayList<>();
    private final String master;
    private final List<String> keys;
    private final int maxGroups;

    DatasetReducer(ReportCompiler.Plan plan, int maxGroups) {
        this.maxGroups = maxGroups;
        master = plan.steps().getLast().spec().at("/layout/dataset").asText();
        var join = new ArrayList<String>();
        for (var step : plan.steps()) {
            var n = step.spec();
            switch (step.op()) {
                case READ -> metrics.put(n.path("id").asText(), new ArrayList<>());
                case MEASURE -> {
                    check(
                            !"derived".equals(n.path("kind").asText()),
                            "DERIVED_MEASURE_REQUIRES_FORMULA");
                    metrics.get(n.path("dataset").asText()).add(n);
                }
                case GROUP -> {
                    String ds = n.path("dataset").asText();
                    check(relations.put(ds, n) == null, "MULTIPLE_RELATION_GRAINS");
                    var tuple = names(n.path("keys"), "master");
                    if (join.isEmpty()) join.addAll(tuple);
                    check(join.equals(tuple), "INCOMPATIBLE_GRAINS");
                }
                case CELL -> cells.add(n);
                default -> {}
            }
        }
        keys = List.copyOf(join);
        metrics.forEach(
                (id, ms) -> {
                    totals.put(id, new Bucket(ms));
                    grains.put(id, new HashSet<>());
                    index.put(id, new LinkedHashMap<>());
                });
    }

    List<JsonNode> measures(String id) {
        return metrics.get(id);
    }

    boolean detail(String id) {
        return relations.containsKey(id);
    }

    // Resolve each level against the same governed source. Ratios, distinct counts and
    // averages cannot be combined from scalar leaf values.
    List<String> subtotalKeys(String id) {
        if (id.equals(master)) return keys;
        if (!detail(id)) return List.of();
        return names(relations.get(id).path("keys"), "detail");
    }

    void exact(
            String id,
            Map<String, BigDecimal> total,
            Map<List<Object>, Map<String, BigDecimal>> groups) {
        var buckets = index.get(id);
        check(buckets.keySet().equals(groups.keySet()), "METRIC_GROUP_MISMATCH");
        totals.get(id).exact = total;
        groups.forEach((key, values) -> buckets.get(key).exact = values);
    }

    static List<Object> key(Map<String, Object> row, List<String> fields) {
        var result = fields.stream().map(row::get).toList();
        check(result.stream().noneMatch(Objects::isNull), "NULL_KEY");
        return result;
    }

    void accept(String id, List<String> grain, Map<String, Object> row) {
        check(grains.get(id).add(key(row, grain)), "DUPLICATE_GRAIN");
        var rel = relations.get(id);
        if (rel == null && !master.equals(id) || keys.isEmpty()) {
            totals.get(id).add(row);
            return;
        }
        var tuple = key(row, rel == null ? keys : names(rel.path("keys"), "detail"));
        if (rel != null && !index.get(master).containsKey(tuple)) {
            check("ignore".equals(rel.path("orphans").asText()), "ORPHAN_DETAIL");
            return;
        }
        var map = index.get(id);
        var bucket = map.computeIfAbsent(tuple, k -> new Bucket(metrics.get(id)));
        check(map.size() <= maxGroups, "GROUP_LIMIT");
        if (rel != null && "oneToOne".equals(rel.path("cardinality").asText()))
            check(bucket.rows == 0, "CARDINALITY");
        bucket.add(row);
        totals.get(id).add(row);
    }

    private void derived(Map<String, BigDecimal> values) {
        // Only relative subtraction of two additive detail totals is distributive here.
        var refs = new HashMap<String, String>();
        for (var c : cells) {
            var n = c.path("content");
            if ("detailAggregate".equals(n.path("kind").asText())) {
                var measure = n.path("measure").asText();
                if (metrics.values().stream()
                        .flatMap(Collection::stream)
                        .anyMatch(
                                m ->
                                        measure.equals(m.path("id").asText())
                                                && "sum".equals(m.path("op").asText())))
                    refs.put(c.path("id").asText(), measure);
            }
            if (!"formula".equals(n.path("kind").asText())) continue;
            var expr = n.path("expr");
            if (!"sub".equals(expr.path("op").asText())) continue;
            var a = expr.path("left");
            var b = expr.path("right");
            if (!relative(a) || !relative(b)) continue;
            String left = refs.get(a.path("cell").asText()),
                    right = refs.get(b.path("cell").asText());
            if (left == null || right == null) continue;
            var x = values.get(left);
            var y = values.get(right);
            values.put(
                    "cell/" + c.path("id").asText(), x == null || y == null ? null : x.subtract(y));
        }
    }

    private boolean relative(JsonNode node) {
        return "relative".equals(node.path("rowMode").asText())
                && "relative".equals(node.path("columnMode").asText());
    }

    Result finish() {
        var result = new LinkedHashMap<String, BigDecimal>();
        totals.values().forEach(t -> result.putAll(t.finish()));
        derived(result);
        var groups = new ArrayList<Group>();
        if (!keys.isEmpty())
            index.get(master)
                    .forEach(
                            (key, value) -> {
                                var row = value.finish();
                                relations.forEach(
                                        (ds, rel) -> {
                                            var bucket = index.get(ds).get(key);
                                            if (bucket != null) row.putAll(bucket.finish());
                                            else
                                                for (var m : metrics.get(ds))
                                                    row.put(
                                                            m.path("id").asText(),
                                                            "zero"
                                                                            .equals(
                                                                                    rel.path(
                                                                                                    "empty")
                                                                                            .asText())
                                                                    ? BigDecimal.ZERO
                                                                    : null);
                                        });
                                derived(row);
                                groups.add(new Group(key, row));
                            });
        return new Result(result, groups);
    }
}

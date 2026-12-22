package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Only declared dimensional tuples and sufficient statistics leave the request. */
public final class ChartProjection {
    public record Stat(String total, long count) {}

    public record Leaf(List<String> path, long count, String value, Map<String, Stat> channels) {
        public Leaf(List<String> path, long count, String value) {
            this(path, count, value, Map.of());
        }
    }

    public record Chart(
            JsonNode spec, List<String> labels, List<Leaf> leaves, List<Integer> pivotKeys) {}

    // Tuple order comes from the compiler. Never infer links from matching field names.
    static Map<String, List<String>> bindings(ReportCompiler.Plan plan) {
        String master = plan.steps().getLast().spec().at("/layout/dataset").asText();
        if (master.isBlank()) return Map.of();
        var map = new HashMap<String, List<String>>();
        for (var step : plan.steps()) {
            if (step.op() != ReportCompiler.Op.GROUP) continue;
            var rel = step.spec();
            String detail = rel.path("dataset").asText();
            var left = names(rel.path("keys"), "master");
            var right = names(rel.path("keys"), "detail");
            if (detail.isBlank()
                    || left.isEmpty()
                    || left.contains("")
                    || right.contains("")
                    || new HashSet<>(left).size() != left.size()
                    || new HashSet<>(right).size() != right.size()
                    || !map.computeIfAbsent(master, ignored -> left).equals(left)
                    || map.putIfAbsent(detail, right) != null) return Map.of();
        }
        return Map.copyOf(map);
    }

    static List<Integer> positions(List<String> levels, List<String> tuple) {
        if (tuple == null
                || new HashSet<>(levels).size() != levels.size()
                || !levels.containsAll(tuple)) return List.of();
        return tuple.stream().map(levels::indexOf).toList();
    }

    public record Board(int refreshSeconds, List<Chart> charts, JsonNode stage) {}

    private static final class Bucket {
        long count;
        BigDecimal value;
        final Map<String, Stat> stats = new TreeMap<>();

        void add(String name, Object raw) {
            if (raw == null) return;
            BigDecimal number = new BigDecimal(raw.toString());
            Stat prev = stats.get(name);
            BigDecimal total =
                    prev == null
                            ? number
                            : name.equals("order")
                                    ? number.min(new BigDecimal(prev.total()))
                                    : number.add(new BigDecimal(prev.total()));
            stats.put(name, new Stat(total.toPlainString(), prev == null ? 1 : prev.count() + 1));
        }

        void accept(BigDecimal x, String op) {
            if (x == null) return;
            count++;
            value =
                    value == null
                            ? x
                            : switch (op) {
                                case "min" -> value.min(x);
                                case "max" -> value.max(x);
                                default -> value.add(x);
                            };
        }
    }

    private final JsonNode spec;
    private final List<String> levels;
    private final String field, op;
    private final List<String> labels;

    // A category can contain many distinct directed routes. Never average their endpoints.
    private record Group(List<String> path, List<BigDecimal> endpoints) {}

    private static final List<String> ENDPOINTS = List.of("x", "y", "toX", "toY");

    private List<BigDecimal> endpoints(Map<String, Object> row) {
        if (!"flow".equals(spec.path("mark").asText())) return List.of();
        return ENDPOINTS.stream()
                .map(
                        axis -> {
                            var raw = row.get(spec.path("channels").path(axis).asText());
                            return raw == null
                                    ? null
                                    : new BigDecimal(raw.toString()).stripTrailingZeros();
                        })
                .toList();
    }

    private final Map<Group, Bucket> data = new LinkedHashMap<>();
    private int chars;

    ChartProjection(JsonNode spec, JsonNode dataset) {
        this.spec = spec;
        levels = names(spec.path("levels"), null);
        field = spec.path("field").asText();
        op = spec.path("aggregate").asText();
        Map<String, String> captions = new HashMap<>();
        for (var f : dataset.path("fields"))
            captions.put(f.path("id").asText(), f.path("label").asText());
        labels = levels.stream().map(captions::get).toList();
    }

    void accept(Map<String, Object> row) {
        var path =
                levels.stream()
                        .map(
                                id -> {
                                    var v = row.get(id);
                                    return v instanceof BigDecimal n
                                            ? n.toPlainString()
                                            : Objects.toString(v, null);
                                })
                        .toList();
        var b =
                data.computeIfAbsent(
                        new Group(path, endpoints(row)),
                        k -> {
                            for (var s : k.path())
                                if (s != null) {
                                    chars += s.length();
                                    check(
                                            s.length() <= 2000 && chars <= 150000,
                                            "CHART_LABEL_LIMIT");
                                }
                            return new Bucket();
                        });
        check(data.size() <= DatasetReader.GROUP_CAP, "CHART_GROUP_LIMIT");
        spec.path("channels")
                .fields()
                .forEachRemaining(e -> b.add(e.getKey(), row.get(e.getValue().asText())));
        var v = row.get(field);
        b.accept(
                "count".equals(op)
                        ? BigDecimal.ONE
                        : v == null ? null : new BigDecimal(v.toString()),
                op);
    }

    Chart result() {
        return result(Map.of());
    }

    Chart result(Map<String, List<String>> bindings) {
        var leaves = new ArrayList<Leaf>();
        data.forEach(
                (k, v) ->
                        leaves.add(
                                new Leaf(
                                        k.path(),
                                        v.count,
                                        v.value == null ? null : v.value.toPlainString(),
                                        Map.copyOf(v.stats))));
        var keys = positions(levels, bindings.get(spec.path("dataset").asText()));
        return new Chart(spec, labels, leaves, keys);
    }
}

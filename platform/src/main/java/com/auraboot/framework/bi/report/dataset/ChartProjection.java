package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Only declared dimensional tuples and sufficient statistics leave the request. */
public final class ChartProjection {
    public record Leaf(List<String> path, long count, String value) {}

    public record Chart(JsonNode spec, List<String> labels, List<Leaf> leaves) {}

    public record Board(int refreshSeconds, List<Chart> charts) {}

    private static final class Bucket {
        long count;
        BigDecimal value;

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
    private final Map<List<String>, Bucket> data = new LinkedHashMap<>();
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
                        path,
                        k -> {
                            for (var s : k)
                                if (s != null) {
                                    chars += s.length();
                                    check(
                                            s.length() <= 2000 && chars <= 150000,
                                            "CHART_LABEL_LIMIT");
                                }
                            return new Bucket();
                        });
        check(data.size() <= DatasetReader.GROUP_CAP, "CHART_GROUP_LIMIT");
        var v = row.get(field);
        b.accept(
                "count".equals(op)
                        ? BigDecimal.ONE
                        : v == null ? null : new BigDecimal(v.toString()),
                op);
    }

    Chart result() {
        var leaves = new ArrayList<Leaf>();
        data.forEach(
                (k, v) ->
                        leaves.add(
                                new Leaf(
                                        k,
                                        v.count,
                                        v.value == null ? null : v.value.toPlainString())));
        return new Chart(spec, labels, leaves);
    }
}

package com.auraboot.framework.bi.report.runtime;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

enum TraceEvidence {
    ADDITIVE,
    MARGINAL,
    INSUFFICIENT;

    static void inputs(int size) {
        RunProtocol.require(size <= 128, 413, "TRACE_INPUT_LIMIT");
    }

    static void results(int size) {
        RunProtocol.require(size <= 512, 413, "TRACE_OUTPUT_LIMIT");
    }

    record Stage(String kind, int input, int output, int matched, List<String> grain) {}

    record Proof(int inputs, int selected, int origins, int effects, String reconciled,
                 List<Stage> stages) {}

    static Proof proof(SharedDatasets.Check check, int inputs, int selected, int origins,
                       int effects, TraceEvidence evidence, BigDecimal total) {
        var stages = new ArrayList<Stage>();
        for (var link : check.plan()) {
            if (link.parent() == null) {
                stages.add(new Stage("main", link.input(), link.groups(), -1, List.of()));
            } else {
                stages.add(new Stage("join", link.input(), link.groups(), link.linked(), List.of()));
            }
        }
        for (var step : check.stages()) {
            var grain = step.fields().stream()
                    .filter(field -> step.grain().contains(field.path("id").asText()))
                    .map(field -> field.path("label").asText())
                    .filter(label -> !label.isBlank())
                    .toList();
            stages.add(new Stage(step.kind(), step.input(), step.output(), -1, grain));
        }
        stages.add(new Stage("scope", check.count(), selected, -1, List.of()));
        return new Proof(inputs, selected, origins, effects,
                evidence == ADDITIVE ? AnalysisConversion.decimal(total) : null, List.copyOf(stages));
    }

    record Comparison(String metric, String actual, String reference, String baseline, String difference) {}

    // Only compare two explicitly published sums at one authorized output grain.
    // Never derive the reference from intermediate inputs or leave-one-out effects.
    static Comparison compare(List<com.fasterxml.jackson.databind.JsonNode> steps,
                              List<Map<String, Object>> selected, String field, String op) {
        if (selected.size() != 1 || !"sum".equals(op) || steps.isEmpty()) return null;
        var group = steps.getLast();
        var metrics = group.path("metrics");
        if (!"group".equals(group.path("kind").asText()) || metrics.size() != 2) return null;
        var a = metrics.path(0);
        var b = metrics.path(1);
        if (!field.equals(a.path("id").asText())) {
            var tmp = a;
            a = b;
            b = tmp;
        }
        if (!field.equals(a.path("id").asText()) || field.equals(b.path("id").asText())
                || !"sum".equals(a.path("op").asText()) || !"sum".equals(b.path("op").asText()))
            return null;
        var left = a.path("label").asText("");
        var right = b.path("label").asText("");
        if (left.isBlank() || right.isBlank() || left.equals(right)) return null;
        var row = selected.getFirst();
        if (!(row.get(field) instanceof Number x)
                || !(row.get(b.path("id").asText()) instanceof Number y)) return null;
        var actual = new BigDecimal(x.toString());
        var baseline = new BigDecimal(y.toString());
        return new Comparison(left, AnalysisConversion.decimal(actual), right,
                AnalysisConversion.decimal(baseline), AnalysisConversion.decimal(actual.subtract(baseline)));
    }

    static Map<String, String> verify(String original, String current) {
        var before = new BigDecimal(original);
        var after = new BigDecimal(current);
        return Map.of("before", original, "current", current,
                "delta", AnalysisConversion.decimal(after.subtract(before)));
    }

    // A zero residual alone cannot prove independence for overlapping sources.
    static TraceEvidence classify(
            boolean independent, String op, BigDecimal total, List<Map<String, Object>> rows) {
        if (total == null
                || rows.isEmpty()
                || rows.stream().anyMatch(row -> row.get("_impact") == null)) return INSUFFICIENT;
        if (!independent || !List.of("sum", "count", "countRows").contains(op)) return MARGINAL;
        var sum =
                rows.stream()
                        .map(row -> new BigDecimal((String) row.get("_impact")))
                        .reduce(BigDecimal.ZERO, BigDecimal::add);
        return sum.compareTo(total) == 0 ? ADDITIVE : INSUFFICIENT;
    }
}

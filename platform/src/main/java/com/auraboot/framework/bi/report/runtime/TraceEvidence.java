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

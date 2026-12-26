package com.auraboot.framework.bi.report.runtime;

import java.math.BigDecimal;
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

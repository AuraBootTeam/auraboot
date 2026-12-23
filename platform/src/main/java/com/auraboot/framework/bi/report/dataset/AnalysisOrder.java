package com.auraboot.framework.bi.report.dataset;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Presentation only. Keep the entire authorized population for totals and derived metrics. */
record AnalysisOrder(List<String> axes, String measure, boolean ascending, int top) {
    static AnalysisOrder from(JsonNode root) {
        var order = root.path("analysisOrder");
        return new AnalysisOrder(DatasetValues.names(order.path("axes"), null),
                order.path("measure").asText(), "asc".equals(order.path("direction").asText()),
                order.path("top").asInt());
    }

    List<List<Object>> select(Collection<List<Object>> keys,
            Map<List<Object>, Map<String, BigDecimal>> values) {
        Comparator<BigDecimal> direction = ascending ? Comparator.naturalOrder() : Comparator.reverseOrder();
        // Stable sort preserves input order for ties. Missing values always come last.
        return keys.stream().sorted(Comparator.comparing(key -> values.get(key).get(measure),
                Comparator.nullsLast(direction))).limit(top == 0 ? keys.size() : top).toList();
    }
}

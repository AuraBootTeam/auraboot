package com.auraboot.framework.bi.report.dataset;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Presentation only. Keep the entire authorized population for totals and derived metrics. */
public record AnalysisOrder(List<String> axes, String measure, boolean ascending, int top) {
    public static final int MAX_TOP = 10000;

    public static boolean valid(String sort, int limit) {
        return limit >= 0 && limit <= MAX_TOP && Set.of("source", "asc", "desc").contains(Objects.toString(sort, ""));
    }

    /** A source-order request with a limit is a descending ranking. */
    public static boolean matches(JsonNode root, List<String> axes, String sort, int limit, String rank) {
        if (!valid(sort, limit)) return false;
        if (limit == 0 && "source".equals(sort)) return !root.has("analysisOrder");
        var actual = root.path("analysisOrder");
        return actual.path("direction").asText().equals("asc".equals(sort) ? "asc" : "desc")
                && from(root).equals(new AnalysisOrder(axes, rank, "asc".equals(sort), limit));
    }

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

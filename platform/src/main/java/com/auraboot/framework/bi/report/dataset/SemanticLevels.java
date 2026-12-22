package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import java.math.BigDecimal;
import java.util.*;

/** Exact semantic projections for one dataset read. No sharing across users or snapshots. */
final class SemanticLevels {
    private final Set<List<String>> requested = new LinkedHashSet<>();
    private final Map<List<String>, Map<List<Object>, Map<String, BigDecimal>>> values =
            new HashMap<>();

    SemanticLevels(Collection<List<String>> levels, List<String> grain) {
        for (var level : levels) {
            check(grain.containsAll(level), "METRIC_GRAIN");
            if (!level.isEmpty() && !level.containsAll(grain)) requested.add(List.copyOf(level));
        }
        check(requested.size() <= 32, "PROJECTION_BUDGET");
    }

    Set<List<String>> requested() {
        return Collections.unmodifiableSet(requested);
    }

    void bind(List<String> fields, Map<List<Object>, Map<String, BigDecimal>> groups) {
        check(
                requested.contains(fields) && values.putIfAbsent(fields, groups) == null,
                "METRIC_GROUP");
    }

    Map<List<Object>, Map<String, BigDecimal>> resolve(
            List<String> fields, Set<List<Object>> keys) {
        if (!requested.contains(fields)) return null;
        var result = values.get(fields);
        check(result != null && result.keySet().equals(keys), "METRIC_GROUP_MISMATCH");
        return result;
    }
}

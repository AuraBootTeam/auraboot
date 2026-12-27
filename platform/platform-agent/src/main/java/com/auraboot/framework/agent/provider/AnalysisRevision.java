package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * A follow-up changes a single aspect of the validated plan. The original page scope is immutable.
 */
final class AnalysisRevision {
    private AnalysisRevision() {}

    static Map<String, Object> revise(Map<String, Object> original, Map<?, ?> change) {
        var next = new LinkedHashMap<>(original);
        if (!(change.get("op") instanceof String op) || change.size() != 2) {
            throw unavailable();
        }
        if ("add".equals(op) && change.get("rule") instanceof Map<?, ?> rule) {
            var rules = new ArrayList<Object>();
            if (original.get("rules") instanceof List<?> previous) {
                rules.addAll(previous);
            }
            rules.add(rule);
            if (rules.size() > 5) {
                throw unavailable();
            }
            next.put("rules", rules);
        } else if ("remove".equals(op)
                && change.containsKey("position")
                && original.get("rules") instanceof List<?> previous) {
            var rules = new ArrayList<>(previous);
            int position = RelatedAggregation.number(change.get("position")).intValueExact();
            if (position < 1 || position > rules.size()) {
                throw unavailable();
            }
            rules.remove(position - 1);
            if (rules.isEmpty()) {
                next.remove("rules");
            } else {
                next.put("rules", rules);
            }
        } else if ("summarize".equals(op)
                && change.get("aggregate") instanceof Map<?, ?> plan
                && !original.containsKey("aggregate")) {
            next.put("aggregate", plan);
        } else if ("drill".equals(op)
                && change.get("group") instanceof String label
                && original.get("aggregate") instanceof Map<?, ?> plan
                && plan.get("groupBy") instanceof String field
                && !Set.of("each", "all").contains(field)
                && !original.containsKey("drill")
                && !plan.containsKey("currency")) {
            next.put("drill", Map.of("field", field, "label", label));
            var revised = new LinkedHashMap<Object, Object>(plan);
            for (String option : List.of("having", "orderBy", "limit")) revised.remove(option);
            revised.put("groupBy", "each");
            next.put("aggregate", revised);
        } else if ("group".equals(op)
                && change.get("groupBy") instanceof String field
                && original.get("aggregate") instanceof Map<?, ?> plan) {
            var revised = new LinkedHashMap<Object, Object>(plan);
            revised.put("groupBy", field);
            next.put("aggregate", revised);
        } else {
            throw unavailable();
        }
        if (!next.containsKey("rules") && !next.containsKey("aggregate")) {
            throw unavailable();
        }
        return next;
    }
}

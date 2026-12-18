package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/**
 * Resolve only the transitive leaves of a displayed metric. Never expose operands to the reader.
 */
final class DrillFormula {
    record Leaf(JsonNode measure, JsonNode dataset, Map<String, String> mapping) {}

    private final Map<String, Leaf> leaves = new LinkedHashMap<>();
    private final Map<String, ReportFormula> formulas = new LinkedHashMap<>();
    private final Map<String, JsonNode> measures = new HashMap<>();
    private final Map<String, JsonNode> datasets = new HashMap<>();
    private final Set<String> visiting = new HashSet<>();
    private final JsonNode doc;
    private final String master;
    private final String output;

    private DrillFormula(JsonNode doc, JsonNode measure) {
        this.doc = doc;
        master = measure.path("dataset").asText();
        output = measure.path("id").asText();
        doc.path("measures").forEach(m -> measures.put(m.path("id").asText(), m));
        doc.path("datasets").forEach(d -> datasets.put(d.path("id").asText(), d));
    }

    static DrillFormula plan(JsonNode doc, JsonNode measure) {
        var plan = new DrillFormula(doc, measure);
        if (!plan.visit(plan.output)
                || plan.leaves.values().stream().noneMatch(l -> l.mapping() == null)) return null;
        return plan;
    }

    Collection<Leaf> inputs() {
        return leaves.values();
    }

    private boolean visit(String id) {
        if (leaves.containsKey(id) || formulas.containsKey(id)) return true;
        var m = measures.get(id);
        if (m == null || visiting.size() >= 64 || !visiting.add(id)) return false;
        String dataset = m.path("dataset").asText();
        switch (m.path("kind").asText()) {
            case "metric" -> {
                var ds = datasets.get(dataset);
                if (ds == null
                        || !"semantic".equals(ds.at("/source/kind").asText())
                        || leaves.size() >= 16) return false;
                var mapping = master.equals(dataset) ? null : keys(ds, dataset);
                if (mapping != null && mapping.isEmpty()) return false;
                leaves.put(id, new Leaf(m, ds, mapping));
            }
            case "derived" -> {
                if (!references(m.path("expr"))) return false;
                formulas.put(id, new ReportFormula(m.path("expr"), doc.path("policy")));
            }
            default -> {
                return false;
            }
        }
        visiting.remove(id);
        return true;
    }

    private boolean references(JsonNode expr) {
        if ("measure".equals(expr.path("kind").asText()))
            return visit(expr.path("measure").asText());
        for (var child : expr) if (!references(child)) return false;
        return true;
    }

    // Field names alone never establish a relationship.
    private Map<String, String> keys(JsonNode detail, String dataset) {
        if (!master.equals(doc.at("/layout/dataset").asText())) return Map.of();
        var grain = DatasetValues.names(detail.path("grain"), null);
        var map = new LinkedHashMap<String, String>();
        for (var relation : doc.at("/layout/analytics/relations")) {
            if (!dataset.equals(relation.path("dataset").asText())) continue;
            if (!map.isEmpty()) return Map.of();
            for (var key : relation.path("keys")) {
                var from = key.path("master").asText();
                var to = key.path("detail").asText();
                if (!grain.contains(to) || map.containsValue(to) || map.put(from, to) != null)
                    return Map.of();
            }
        }
        return map;
    }

    String evaluate(Map<String, BigDecimal> values) {
        var scope =
                new ReportFormula.Scope() {
                    public BigDecimal measure(String id) {
                        require(values.containsKey(id), 422, "DRILL_INPUT");
                        return values.get(id);
                    }

                    public List<BigDecimal> resolve(JsonNode selection) {
                        throw new IllegalArgumentException("GRID_REQUIRED");
                    }
                };
        formulas.forEach((id, f) -> values.put(id, f.evaluate(scope)));
        var value = values.get(output);
        return value == null ? null : value.stripTrailingZeros().toPlainString();
    }
}

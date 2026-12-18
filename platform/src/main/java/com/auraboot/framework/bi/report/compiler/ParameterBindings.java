package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/** Parameter rules use the same dependency order during binding and runtime evaluation. */
public final class ParameterBindings {
    private ParameterBindings() {}

    private static final List<String> RULES =
            List.of("requiredWhen", "readOnlyWhen", "visibleWhen");

    public static List<JsonNode> order(JsonNode definitions) {
        var all = new LinkedHashMap<String, JsonNode>();
        definitions.forEach(d -> all.put(d.path("id").asText(), d));
        var result = new ArrayList<JsonNode>();
        var visiting = new HashSet<String>();
        var done = new HashSet<String>();
        for (var d : all.values()) visit(d, all, result, visiting, done);
        return result;
    }

    private static void visit(
            JsonNode d,
            Map<String, JsonNode> all,
            List<JsonNode> result,
            Set<String> visiting,
            Set<String> done) {
        String id = d.path("id").asText();
        if (done.contains(id)) return;
        require(visiting.size() < 64 && visiting.add(id), "PARAMETER_CYCLE", "/parameters");
        if (d.has("defaultFrom")) {
            var from = source(d, all, d.get("defaultFrom").asText());
            String kind = d.path("kind").asText();
            boolean compatible =
                    kind.equals("dateRange") && d.has("period")
                            ? "date".equals(from.path("kind").asText())
                            : kind.equals(from.path("kind").asText()) && !kind.equals("select");
            require(
                    compatible
                            && !d.path("multiple").asBoolean()
                            && !from.path("multiple").asBoolean(),
                    "PARAMETER_DEFAULT_TYPE",
                    "/parameters");
            visit(from, all, result, visiting, done);
        }
        for (String name : RULES) {
            if (!d.has(name)) continue;
            var rule = d.get(name);
            var from = source(d, all, rule.path("source").asText());
            boolean compare = Set.of("eq", "ne").contains(rule.path("op").asText());
            require(
                    compare == rule.has("value")
                            && (!compare
                                    || (!from.path("multiple").asBoolean()
                                            && !"dateRange".equals(from.path("kind").asText()))),
                    "PARAMETER_CONDITION",
                    "/parameters");
            visit(from, all, result, visiting, done);
        }
        visiting.remove(id);
        done.add(id);
        result.add(d);
    }

    private static JsonNode source(JsonNode target, Map<String, JsonNode> all, String id) {
        var from = all.get(id);
        require(
                from != null
                        && "user".equals(from.path("input").asText())
                        && "user".equals(target.path("input").asText())
                        && !target.path("readOnly").asBoolean(),
                "PARAMETER_SOURCE",
                "/parameters");
        return from;
    }

    public static boolean matches(JsonNode rule, Map<String, JsonNode> values) {
        if (rule.isMissingNode()) return false;
        var value = values.get(rule.path("source").asText());
        boolean empty =
                value == null
                        || value.isNull()
                        || value.isMissingNode()
                        || (value.isTextual() && value.asText().isEmpty())
                        || (value.isArray() && value.isEmpty());
        boolean equal = (empty ? "" : value.asText()).equals(rule.path("value").asText());
        return switch (rule.path("op").asText()) {
            case "empty" -> empty;
            case "present" -> !empty;
            case "eq" -> equal;
            case "ne" -> !equal;
            default -> false;
        };
    }

    public static JsonNode preset(JsonNode d, Map<String, JsonNode> values) {
        if (d.has("defaultFrom")) {
            var from = values.get(d.get("defaultFrom").asText());
            if (from != null
                    && !from.isMissingNode()
                    && !from.isNull()
                    && (!from.isTextual() || !from.asText().isEmpty())) {
                if (d.has("period")) {
                    var anchored = d.deepCopy();
                    ((com.fasterxml.jackson.databind.node.ObjectNode) anchored.get("period"))
                            .put("anchor", from.asText());
                    return ReportPeriods.preset(anchored);
                }
                return from;
            }
        }
        return ReportPeriods.preset(d);
    }
}

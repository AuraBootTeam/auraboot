package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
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
            var tests = new ArrayList<JsonNode>();
            collect(d.get(name), tests, 0);
            for (var rule : tests) {
                var from = source(d, all, rule.path("source").asText());
                String op = rule.path("op").asText();
                boolean multi = from.path("multiple").asBoolean();
                String type = from.path("kind").asText();
                boolean valid =
                        switch (op) {
                            case "present", "empty" -> !rule.has("value");
                            case "eq", "ne" ->
                                    rule.has("value") && !multi && !type.equals("dateRange");
                            case "contains" -> multi && !rule.path("value").asText().isBlank();
                            case "gt", "ge", "lt", "le" ->
                                    type.equals("number") && decimal(rule.path("value").asText());
                            default -> false;
                        };
                require(valid, "PARAMETER_CONDITION", "/parameters");
                visit(from, all, result, visiting, done);
            }
        }
        visiting.remove(id);
        done.add(id);
        result.add(d);
    }

    private static boolean decimal(String value) {
        return value.matches("-?[0-9]{1,38}([.][0-9]{1,18})?");
    }

    private static void collect(JsonNode rule, List<JsonNode> tests, int depth) {
        if (!rule.has("terms")) {
            tests.add(rule);
            return;
        }
        var terms = rule.get("terms");
        require(
                depth < 2
                        && terms.isArray()
                        && !terms.isEmpty()
                        && terms.size() <= 8
                        && Set.of("all", "any").contains(rule.path("match").asText()),
                "PARAMETER_CONDITION",
                "/parameters");
        for (var term : terms) collect(term, tests, depth + 1);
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
        if (rule.has("terms")) {
            boolean all = "all".equals(rule.path("match").asText());
            for (var term : rule.get("terms")) if (matches(term, values) != all) return !all;
            return all;
        }
        var value = values.get(rule.path("source").asText());
        boolean empty =
                value == null
                        || value.isNull()
                        || value.isMissingNode()
                        || (value.isTextual() && value.asText().isEmpty())
                        || (value.isArray() && value.isEmpty());
        boolean equal = (empty ? "" : value.asText()).equals(rule.path("value").asText());
        String operator = rule.path("op").asText();
        if (operator.equals("contains")) {
            if (!empty)
                for (var item : value)
                    if (item.asText().equals(rule.path("value").asText())) return true;
            return false;
        }
        if (Set.of("gt", "ge", "lt", "le").contains(operator)) {
            if (empty) return false;
            require(decimal(value.asText()), "PARAMETER_CONDITION", "/parameters");
            int cmp =
                    new BigDecimal(value.asText())
                            .compareTo(new BigDecimal(rule.path("value").asText()));
            return switch (operator) {
                case "gt" -> cmp > 0;
                case "ge" -> cmp >= 0;
                case "lt" -> cmp < 0;
                default -> cmp <= 0;
            };
        }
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

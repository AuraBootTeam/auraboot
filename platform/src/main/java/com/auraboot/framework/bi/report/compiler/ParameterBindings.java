package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Parameter rules use the same dependency order during binding and runtime evaluation. */
public final class ParameterBindings {
    private ParameterBindings() {}

    private static final List<String> RULES =
            List.of(
                    "requiredWhen",
                    "readOnlyWhen",
                    "visibleWhen",
                    "disabledWhen",
                    "clearWhen",
                    "validWhen");

    public static List<JsonNode> order(JsonNode definitions) {
        var all = new LinkedHashMap<String, JsonNode>();
        definitions.forEach(d -> all.put(d.path("id").asText(), d));
        return order(all, Map.of());
    }

    static List<JsonNode> order(Map<String, JsonNode> all, Map<String, String> parents) {
        var result = new ArrayList<JsonNode>();
        var visiting = new HashSet<String>();
        var done = new HashSet<String>();
        for (var d : all.values()) visit(d, all, result, visiting, done, parents);
        return result;
    }

    private static void visit(
            JsonNode d,
            Map<String, JsonNode> all,
            List<JsonNode> result,
            Set<String> visiting,
            Set<String> done,
            Map<String, String> parents) {
        String id = d.path("id").asText();
        if (done.contains(id)) return;
        require(visiting.size() < 64 && visiting.add(id), "PARAMETER_CYCLE", "/parameters");
        if (parents.containsKey(id))
            visit(all.get(parents.get(id)), all, result, visiting, done, parents);
        if (d.has("defaultFormula")) {
            require(
                    "number".equals(d.path("kind").asText())
                            && "user".equals(d.path("input").asText())
                            && !d.has("defaultFrom"),
                    "PARAMETER_DEFAULT_TYPE",
                    "/parameters");
            for (String ref : new ParameterFormula(d.get("defaultFormula").asText()).sources()) {
                var from = source(d, all, ref);
                require(
                        "number".equals(from.path("kind").asText()),
                        "PARAMETER_DEFAULT_TYPE",
                        "/parameters");
                visit(from, all, result, visiting, done, parents);
            }
        }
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
            visit(from, all, result, visiting, done, parents);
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
                boolean compare = rule.has("compareTo");
                if (compare) {
                    var other = source(d, all, rule.get("compareTo").asText());
                    require(
                            !rule.has("value")
                                    && !multi
                                    && !other.path("multiple").asBoolean()
                                    && type.equals(other.path("kind").asText())
                                    && !type.equals("dateRange")
                                    && Set.of("eq", "ne", "gt", "ge", "lt", "le").contains(op),
                            "PARAMETER_CONDITION",
                            "/parameters");
                    if (!name.equals("validWhen"))
                        visit(other, all, result, visiting, done, parents);
                }
                boolean valid =
                        switch (op) {
                            case "present", "empty" -> !rule.has("value");
                            case "eq", "ne" ->
                                    (compare || rule.has("value"))
                                            && !multi
                                            && !type.equals("dateRange");
                            case "contains" -> multi && !rule.path("value").asText().isBlank();
                            case "gt", "ge", "lt", "le" ->
                                    (type.equals("number")
                                                    && (compare
                                                            || decimal(
                                                                    rule.path("value").asText())))
                                            || (compare && type.equals("date"));
                            default -> false;
                        };
                require(valid, "PARAMETER_CONDITION", "/parameters");
                if (!name.equals("validWhen")) visit(from, all, result, visiting, done, parents);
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
        require(tests.size() < 64, "PARAMETER_CONDITION", "/parameters");
        if (!rule.has("terms")) {
            tests.add(rule);
            return;
        }
        var terms = rule.get("terms");
        require(
                depth < 6
                        && terms.isArray()
                        && !terms.isEmpty()
                        && terms.size() <= 8
                        && Set.of("all", "any", "none").contains(rule.path("match").asText()),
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
                        && (!target.path("readOnly").asBoolean() || target.has("defaultFormula")),
                "PARAMETER_SOURCE",
                "/parameters");
        return from;
    }

    public static boolean empty(JsonNode value) {
        return value == null
                || value.isNull()
                || value.isMissingNode()
                || (value.isTextual() && value.asText().isEmpty())
                || (value.isArray() && value.isEmpty());
    }

    public static boolean matches(JsonNode rule, Map<String, JsonNode> values) {
        if (rule.isMissingNode()) return false;
        if (rule.has("terms")) {
            boolean all = "all".equals(rule.path("match").asText());
            boolean none = "none".equals(rule.path("match").asText());
            for (var term : rule.get("terms"))
                if (matches(term, values) != all) return !all && !none;
            return all || none;
        }
        var value = values.get(rule.path("source").asText());
        boolean empty = empty(value);
        var rhs =
                rule.has("compareTo")
                        ? values.get(rule.path("compareTo").asText())
                        : rule.path("value");
        if (rule.has("compareTo")
                && (empty || rhs == null || rhs.isNull() || rhs.asText().isEmpty())) return false;
        boolean equal = (empty ? "" : value.asText()).equals(rhs.asText());
        String operator = rule.path("op").asText();
        if (operator.equals("contains")) {
            if (!empty)
                for (var item : value)
                    if (item.asText().equals(rule.path("value").asText())) return true;
            return false;
        }
        if (Set.of("gt", "ge", "lt", "le").contains(operator)) {
            if (empty) return false;
            int cmp;
            if (rule.has("compareTo") && value.asText().matches("[0-9]{4}-[0-9]{2}-[0-9]{2}"))
                cmp = value.asText().compareTo(rhs.asText());
            else {
                require(
                        decimal(value.asText()) && decimal(rhs.asText()),
                        "PARAMETER_CONDITION",
                        "/parameters");
                cmp = new BigDecimal(value.asText()).compareTo(new BigDecimal(rhs.asText()));
            }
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
        if (d.has("defaultFormula")) {
            var result = new ParameterFormula(d.get("defaultFormula").asText()).evaluate(values);
            if (result != null) return com.fasterxml.jackson.databind.node.TextNode.valueOf(result);
        }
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

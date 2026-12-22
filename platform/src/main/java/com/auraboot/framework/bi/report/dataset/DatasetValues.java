package com.auraboot.framework.bi.report.dataset;

import com.auraboot.framework.bi.report.compiler.ParameterBindings;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.*;

final class DatasetValues {
    private DatasetValues() {}

    static void check(boolean ok, String reason) {
        if (!ok) throw new BusinessException(ResponseCode.BadParam, reason);
    }

    static List<String> names(JsonNode nodes, String field) {
        List<String> list = new ArrayList<>();
        for (var n : nodes) list.add(field == null ? n.asText() : n.path(field).asText());
        return list;
    }

    static Object typed(Object value, String type) {
        if (value == null) return null;
        try {
            return switch (type) {
                case "date" -> LocalDate.parse(value.toString());
                case "integer" -> new BigDecimal(value.toString()).toBigIntegerExact();
                case "decimal", "number" -> new BigDecimal(value.toString()).stripTrailingZeros();
                case "boolean" -> {
                    check(value instanceof Boolean, "BOOLEAN_REQUIRED");
                    yield value;
                }
                default -> value.toString();
            };
        } catch (NumberFormatException | ArithmeticException | DateTimeParseException invalid) {
            throw new BusinessException(ResponseCode.BadParam, "DATASET_TYPE", invalid);
        }
    }

    static Map<String, Object> parameters(JsonNode definitions, Map<String, JsonNode> supplied) {
        var result = new HashMap<String, Object>();
        var unknown = new HashSet<>(supplied.keySet());
        var resolved = new HashMap<String, JsonNode>();
        for (var def : ParameterBindings.order(definitions)) {
            String id = def.path("id").asText();
            unknown.remove(id);
            boolean cleared = ParameterBindings.matches(def.path("clearWhen"), resolved);
            var preset =
                    cleared
                            ? com.fasterxml.jackson.databind.node.MissingNode.getInstance()
                            : ParameterBindings.preset(def, resolved);
            boolean required =
                    def.path("required").asBoolean()
                            || ParameterBindings.matches(def.path("requiredWhen"), resolved);
            required &= !cleared;
            boolean locked =
                    cleared
                            || ParameterBindings.matches(def.path("disabledWhen"), resolved)
                            || def.path("readOnly").asBoolean()
                            || ParameterBindings.matches(def.path("readOnlyWhen"), resolved);
            var value = supplied.getOrDefault(id, preset);
            if (locked)
                check(
                        preset.equals(value)
                                || (preset.isMissingNode() && (value == null || value.isNull())),
                        "PARAMETER_READ_ONLY");
            resolved.put(id, value);
            if (value == null || value.isMissingNode() || value.isNull()) {
                check(!required, "PARAMETER_REQUIRED");
                continue;
            }
            String kind = def.path("kind").asText();
            if (def.path("multiple").asBoolean()) {
                check(value.isArray() && value.size() <= 100, "PARAMETER_LIST");
                var items = new LinkedHashSet<String>();
                for (var item : value) {
                    check(
                            item.isTextual()
                                    && !item.asText().isBlank()
                                    && item.asText().length() <= 512,
                            "PARAMETER_LIST");
                    items.add(item.asText());
                }
                check(!items.isEmpty() || !required, "PARAMETER_REQUIRED");
                result.put(id, List.copyOf(items));
            } else if ("dateRange".equals(kind)) {
                var start = (LocalDate) typed(value.path("start").asText(), "date");
                var end = (LocalDate) typed(value.path("end").asText(), "date");
                check(!start.isAfter(end), "PERIOD_ORDER");
                if (def.has("period"))
                    check(
                            com.auraboot.framework.bi.report.compiler.ReportPeriods.interval(
                                            def.path("period"), start, 0)
                                    .equals(value),
                            "PERIOD_BOUNDARY");
                result.put(id, Map.of("start", start, "end", end));
            } else {
                check(value.isValueNode() && value.asText().length() <= 2000, "PARAMETER_TYPE");
                check(!required || !value.asText().isEmpty(), "PARAMETER_REQUIRED");
                if ("select".equals(kind))
                    check(
                            names(def.path("options"), "value").contains(value.asText()),
                            "PARAMETER_OPTION");
                result.put(id, typed(value.asText(), kind));
            }
        }
        for (var def : definitions) {
            if (def.has("validWhen")
                    && !ParameterBindings.empty(resolved.get(def.path("id").asText()))) {
                check(
                        ParameterBindings.matches(def.path("validWhen"), resolved),
                        "PARAMETER_VALIDATION:" + def.path("id").asText());
            }
        }
        check(unknown.isEmpty(), "UNKNOWN_PARAMETER");
        return result;
    }

    static Object resolve(JsonNode arg, Map<String, Object> params) {
        if (arg.has("param")) return params.get(arg.path("param").asText());
        var val = arg.path("value");
        if (val.isBoolean()) return val.booleanValue();
        return val.isNumber() ? val.numberValue() : val.asText();
    }

    record Predicate(String field, String op, Object expected) {
        @SuppressWarnings("unchecked")
        boolean accepts(Map<String, Object> row) {
            Object actual = row.get(field);
            if (actual == null) return false;
            if ("in".equals(op))
                return ((List<?>) expected)
                        .stream().anyMatch(v -> ((Comparable<Object>) actual).compareTo(v) == 0);
            int cmp = ((Comparable<Object>) actual).compareTo(expected);
            return switch (op) {
                case "eq" -> cmp == 0;
                case "ne" -> cmp != 0;
                case "gt" -> cmp > 0;
                case "ge" -> cmp >= 0;
                case "lt" -> cmp < 0;
                case "le" -> cmp <= 0;
                default -> throw new BusinessException(ResponseCode.BadParam, "FILTER_OPERATOR");
            };
        }
    }

    static List<Predicate> filters(JsonNode ds, Map<String, Object> params) {
        var types = new HashMap<String, String>();
        ds.path("fields").forEach(f -> types.put(f.path("id").asText(), f.path("type").asText()));
        var predicates = new ArrayList<Predicate>();
        for (var f : ds.path("filters")) {
            var field = f.path("field").asText();
            var op = f.path("operator").asText();
            var v = resolve(f.path("value"), params);
            if (v == null && "omit".equals(f.path("missing").asText())) continue;
            check(v != null && types.containsKey(field), "FILTER_BINDING");
            if ("in".equals(op)) {
                check(v instanceof List, "PARAMETER_LIST");
                predicates.add(
                        new Predicate(
                                field,
                                "in",
                                ((List<?>) v)
                                        .stream().map(x -> typed(x, types.get(field))).toList()));
            } else if ("between".equals(op)) {
                check(v instanceof Map && "date".equals(types.get(field)), "FILTER_RANGE");
                var range = (Map<?, ?>) v;
                predicates.add(new Predicate(field, "ge", range.get("start")));
                predicates.add(new Predicate(field, "le", range.get("end")));
            } else {
                check(!(v instanceof Map), "FILTER_VALUE");
                predicates.add(new Predicate(field, op, typed(v, types.get(field))));
            }
        }
        return predicates;
    }
}

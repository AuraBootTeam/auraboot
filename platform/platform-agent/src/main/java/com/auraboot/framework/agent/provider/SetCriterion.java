package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;
import com.auraboot.framework.meta.constant.SystemFieldConstants;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** Resolve an untrusted business label exactly once, against the authorized published field set. */
record SetCriterion(int level, String caption, Predicate<Map<String, Object>> predicate) {
    private static final Set<String> NUMBERS = Set.of("decimal", "integer", "money", "number", "percentage", "currency", "int");
    private static final Set<String> TIMES = Set.of("datetime", "timestamp");

    static Map<String, Object> definitions(Node node) {
        var fields = new LinkedHashMap<String, Object>();
        node.fields().forEach((key, field) -> {
            if (node.visible().contains(key) && field.label() != null && field.target() == null
                    && !SystemFieldConstants.isSystemField(key) && !key.equals("pid")
                    && !"reference".equals(field.dataType())) {
                if (fields.putIfAbsent(field.label(), field.choices().isEmpty()
                        ? field.dataType() : field.choices().values()) != null) throw unavailable();
            }
        });
        return fields;
    }

    boolean test(Map<String, Object> row) {
        return predicate.test(row);
    }

    static SetCriterion parse(List<Node> nodes, Object raw, Instant now) {
        if (!(raw instanceof Map<?, ?> filter) || !filter.keySet().equals(Set.of("level", "field", "op", "value"))
                || !(filter.get("level") instanceof Number depth) || !depth.toString().matches("[0-3]")
                || depth.intValue() >= nodes.size() || !(filter.get("field") instanceof String label)
                || !(filter.get("op") instanceof String op) || !(filter.get("value") instanceof String value)
                || value.isBlank() || value.length() > 160) throw unavailable();
        Node node = nodes.get(depth.intValue());
        if (!definitions(node).containsKey(label)) throw unavailable();
        var matches = node.fields().entrySet().stream().filter(e -> node.visible().contains(e.getKey())
                && label.equals(e.getValue().label())).toList();
        if (matches.size() != 1) throw unavailable();
        var entry = matches.getFirst();
        var field = entry.getValue();
        var choices = field.choices();
        String symbol = Map.of("eq", "=", "ne", "≠", "gt", ">", "ge", "≥", "lt", "<", "le", "≤",
                "in", "属于", "days", "近").get(op);
        if (symbol == null) throw unavailable();
        Predicate<Object> check;
        if (op.equals("days") && TIMES.contains(field.dataType()) && value.matches("[1-9][0-9]{0,3}")) {
            Instant start = now.minus(Integer.parseInt(value), ChronoUnit.DAYS);
            check = actual -> {
                Instant at = actual instanceof java.util.Date date ? date.toInstant()
                        : actual instanceof java.time.OffsetDateTime offset ? offset.toInstant() : Instant.parse(actual.toString());
                return !at.isBefore(start) && !at.isAfter(now);
            };
        } else if (NUMBERS.contains(field.dataType()) && choices.isEmpty() && !op.equals("in") && !op.equals("days")) {
            if (!value.matches("-?[0-9]+([.][0-9]+)?")) throw unavailable();
            BigDecimal target = new BigDecimal(value);
            check = actual -> {
                int delta = new BigDecimal(actual.toString()).compareTo(target);
                return switch (op) {
                    case "gt" -> delta > 0;
                    case "ge" -> delta >= 0;
                    case "lt" -> delta < 0;
                    case "le" -> delta <= 0;
                    case "ne" -> delta != 0;
                    default -> delta == 0;
                };
            };
        } else {
            if (!Set.of("eq", "ne", "in").contains(op)) throw unavailable();
            var values = op.equals("in") ? Arrays.stream(value.split("[,，]", -1)).map(String::strip).toList() : List.of(value);
            for (var requested : values) {
                if (requested.isBlank() || (!choices.isEmpty() &&
                        choices.values().stream().filter(requested::equals).count() != 1)) throw unavailable();
            }
            check = actual -> {
                Object display = choices.isEmpty() ? actual : choices.get(actual.toString());
                if (display == null) throw unavailable();
                return values.contains(display.toString()) != "ne".equals(op);
            };
        }
        return new SetCriterion(depth.intValue(), node.label() + "·" + label + symbol + value + (op.equals("days") ? "天" : ""),
                row -> row.get(entry.getKey()) != null && check.test(row.get(entry.getKey())));
    }
}

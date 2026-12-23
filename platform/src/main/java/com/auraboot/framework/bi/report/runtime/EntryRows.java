package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.math.*;
import java.time.*;
import java.util.*;

/**
 * Canonicalize user input before the first business write. Values for derived fields are never
 * trusted.
 */
public final class EntryRows {
    private EntryRows() {}

    @Schema(name = "EntryRowsRow")
    public record Row(String key, Map<String, Object> values) {}

    public record Form(
            JsonNode config, Map<String, Map<String, JsonNode>> fields, List<EntrySheet> sheets) {}

    public record Target(String model, String pid, String stamp) {}

    public record Body(
            Map<String, List<Row>> rows,
            Map<String, Target> targets,
            EntryWorkflow.Binding workflow) {
        public Body(Map<String, List<Row>> rows, Map<String, Target> targets) {
            this(rows, targets, null);
        }
    }

    static Form describe(JsonNode doc) {
        Map<String, Map<String, JsonNode>> fields = new LinkedHashMap<>();
        for (var t : doc.at("/fill/tables")) {
            String id = t.path("dataset").asText();
            var columns = new LinkedHashMap<String, JsonNode>();
            for (var d : doc.path("datasets"))
                if (id.equals(d.path("id").asText()))
                    for (var c : t.path("columns"))
                        for (var f : d.path("fields"))
                            if (f.path("id").equals(c.path("field")))
                                columns.put(f.path("id").asText(), f.deepCopy());
            fields.put(id, columns);
        }
        return new Form(doc.path("fill").deepCopy(), fields, EntrySheet.describe(doc));
    }

    // XLSX native booleans, pasted labels and the wire representation share one vocabulary.
    static Boolean flag(String text) {
        return switch (text.strip().toLowerCase(Locale.ROOT)) {
            case "true", "yes", "是", "1" -> true;
            case "false", "no", "否", "0" -> false;
            default -> null;
        };
    }

    private static Object typed(String type, JsonNode c, Object value, String at) {
        if (value == null || value.toString().isBlank()) {
            require(!c.path("required").asBoolean(), 422, "REQUIRED" + at);
            return null;
        }
        String s = value.toString();
        require(s.length() <= 4096, 422, "LENGTH" + at);
        if (c.has("choices")) {
            boolean found = false;
            for (var choice : c.path("choices")) if (s.equals(choice.asText())) found = true;
            require(found, 422, "CHOICE" + at);
        }
        try {
            return switch (type) {
                case "boolean" -> {
                    var flag = flag(s);
                    require(flag != null, 422, "BOOLEAN" + at);
                    yield flag;
                }
                case "integer", "decimal" -> {
                    var n = new BigDecimal(s);
                    require(
                            n.precision() <= 38 && n.scale() >= -38 && n.scale() <= 18,
                            422,
                            "NUMBER" + at);
                    require(
                            (!c.has("minimum") || n.compareTo(c.get("minimum").decimalValue()) >= 0)
                                    && (!c.has("maximum")
                                            || n.compareTo(c.get("maximum").decimalValue()) <= 0),
                            422,
                            "RANGE" + at);
                    yield type.equals("integer") ? n.longValueExact() : n;
                }
                case "date" -> LocalDate.parse(s).toString();
                default -> s;
            };
        } catch (NumberFormatException | ArithmeticException | DateTimeException ex) {
            throw new Problem(422, "TYPE" + at);
        }
    }

    private static BigDecimal operand(Object value, String at) {
        // Draft operands may still contain unchecked input. Bound the scale before arithmetic.
        return (BigDecimal) typed("decimal", com.fasterxml.jackson.databind.node.MissingNode.getInstance(), value, at);
    }

    static Object calculate(JsonNode formula, Map<String, Object> values, String at) {
        Object l = values.get(formula.path("left").asText()),
                r = values.get(formula.path("right").asText());
        if (l == null || r == null) return null;
        var a = operand(l, at);
        var b = operand(r, at);
        if (a == null || b == null) return null;
        return switch (formula.path("op").asText()) {
            case "add" -> a.add(b);
            case "subtract" -> a.subtract(b);
            case "multiply" -> a.multiply(b);
            case "divide" -> {
                require(b.signum() != 0, 422, "DIV_ZERO" + at);
                yield a.divide(b, 12, RoundingMode.HALF_UP).stripTrailingZeros();
            }
            default -> throw new Problem(422, "FORMULA" + at);
        };
    }

    // The compiler permits edges to earlier regions only. Always read canonical rows.
    private static Object linked(
            JsonNode binding, Map<String, List<Row>> prior, int index, int size, String at) {
        List<Row> rows = prior.get(binding.path("dataset").asText());
        require(rows != null && !rows.isEmpty(), 422, "LINK" + at);
        String field = binding.path("field").asText();
        return switch (binding.path("mode").asText()) {
            case "broadcast" -> rows.get(0).values.get(field);
            case "row" -> {
                require(rows.size() == size, 422, "ROW_COUNT" + at);
                yield rows.get(index).values.get(field);
            }
            case "sum" ->
                    rows.stream()
                            .map(r -> r.values.get(field))
                            .map(v -> operand(v, at))
                            .filter(Objects::nonNull)
                            .reduce(BigDecimal.ZERO, BigDecimal::add);
            case "count" -> rows.stream()
                            .map(r -> r.values.get(field))
                            .filter(v -> v != null && !v.toString().isBlank())
                            .count();
            default -> throw new Problem(422, "LINK" + at);
        };
    }

    static Map<String, List<Row>> validate(Form form, Map<String, List<Row>> raw, boolean draft) {
        require(raw != null && raw.keySet().equals(form.fields.keySet()), 422, "ENTRY_TABLES");
        Map<String, List<Row>> out = new LinkedHashMap<>();
        Map<String, Object> master = null;
        int count = 0, table = 0;
        for (var t : form.config.path("tables")) {
            String id = t.path("dataset").asText(), ptr = "/" + (++table);
            var fields = form.fields.get(id);
            var input = raw.get(id);
            require(
                    input != null
                            && (draft || !input.isEmpty())
                            && (input.size() <= 1 || !t.path("single").asBoolean()),
                    422,
                    "ENTRY_ROWS" + ptr);
            var keys = new HashSet<String>();
            var distinct = new HashSet<Object>();
            var rows = new ArrayList<Row>();
            out.put(id, rows);
            int ri = 0;
            for (var row : input) {
                String rowPath = ptr + "/" + (++ri);
                require(++count <= 300, 413, "ENTRY_LIMIT");
                require(
                        row != null
                                && row.key != null
                                && row.key.matches("[A-Za-z0-9_-]{1,64}")
                                && keys.add(row.key)
                                && row.values != null
                                && fields.keySet().containsAll(row.values.keySet()),
                        422,
                        "ENTRY_KEYS" + rowPath);
                Map<String, Object> values = new LinkedHashMap<>();
                int ci = 0;
                for (var c : t.path("columns")) {
                    String f = c.path("field").asText(), at = rowPath + "/" + (++ci);
                    boolean automatic = c.has("region") || c.has("formula")
                            || f.equals(t.at("/link/detail").asText());
                    Object v = automatic ? null : row.values.get(f);
                    require(
                            v == null
                                    || v instanceof String
                                    || v instanceof Number
                                    || v instanceof Boolean,
                            422,
                            "TYPE" + at);
                    if (v != null) require(v.toString().length() <= 4096, 413, "LENGTH" + at);
                    if (!row.values.containsKey(f) && c.has("initial"))
                        v = c.get("initial").asText();
                    String type = fields.get(f).path("type").asText();
                    try {
                        if (c.has("region"))
                            v = linked(c.get("region"), out, ri - 1, input.size(), at);
                        if (c.has("formula")) v = calculate(c.get("formula"), values, at);
                        if (f.equals(t.at("/link/detail").asText())) {
                            v = master == null ? null : master.get(t.at("/link/master").asText());
                            require(v != null, 422, "LINK" + at);
                        }
                        if (!draft || automatic || "boolean".equals(type))
                            v = typed(type, c, v, at);
                    } catch (Problem incomplete) {
                        if (!draft) throw incomplete;
                        // Retain invalid manual input for correction, never trust a derived value.
                        if (automatic) v = null;
                    }
                    if (!draft) {
                        if (f.equals(t.path("unique").asText()))
                            require(
                                    v != null
                                            && distinct.add(
                                                    v instanceof BigDecimal n
                                                            ? n.stripTrailingZeros()
                                                            : v),
                                    422,
                                    "DUPLICATE" + at);
                    }
                    values.put(f, v);
                }
                if (table == 1) master = values;
                rows.add(new Row(row.key, values));
            }
        }
        return out;
    }
}

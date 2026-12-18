package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;

import io.swagger.v3.oas.annotations.media.Schema;

import java.math.BigDecimal;
import java.util.*;
import java.util.function.Predicate;

/** Request-local transformations over authorized projections. No step can open a data source. */
public final class Preparation {
    public record Table(
            List<JsonNode> fields, List<String> grain, List<Map<String, Object>> rows) {}

    @Schema(name = "PreparationStage")
    public record Stage(
            int index,
            String kind,
            int pass,
            int input,
            int output,
            List<JsonNode> fields,
            List<String> grain,
            List<Map<String, Object>> sample) {}

    public record Result(Table table, List<Stage> stages) {}

    private record Edit(List<JsonNode> fields, Predicate<SharedRow> apply) {}

    private record Metric(String input, String output, String op) {}

    private final List<Stage> stages = new ArrayList<>();
    private final Map<String, Table> sources;
    private final boolean preview;
    private final JsonNode policy;
    private int pass;
    private int current;
    private long remaining = 12000000;
    private Table table;
    private PreparationSql sql;

    static Result work(
            Table main,
            Map<String, Table> extra,
            List<JsonNode> steps,
            JsonNode policy,
            boolean finish,
            PreparationSql sql) {
        var p = new Preparation(main, extra, policy, true);
        p.sql = sql;
        return p.execute(steps, finish);
    }

    private Preparation(Table main, Map<String, Table> sources, JsonNode policy, boolean preview) {
        this.table = main;
        this.sources = sources;
        this.policy = policy;
        this.preview = preview;
    }

    public static Result run(
            Table main,
            Map<String, Table> sources,
            List<JsonNode> steps,
            JsonNode policy,
            boolean preview) {
        require(steps.size() <= 32, 422, "PREP_LIMIT");
        var engine = new Preparation(main, sources, policy, preview);
        return engine.execute(steps, true);
    }

    public static Result prefix(
            Table main,
            Map<String, Table> sources,
            List<JsonNode> steps,
            JsonNode policy,
            int through) {
        require(through >= 0 && through <= steps.size() && steps.size() <= 32, 422, "PREP_INDEX");
        return new Preparation(main, sources, policy, true)
                .execute(steps.subList(0, through), false);
    }

    public static void validateSteps(List<JsonNode> steps) {
        require(steps.size() <= 32, 422, "PREP_LIMIT");
        for (var s : steps) {
            require(s != null && s.isObject(), 422, "PREP_STEP");
            switch (text(s, "kind")) {
                case "group" -> {
                    list(s, "keys");
                    require(
                            s.path("metrics").isArray() && !s.path("metrics").isEmpty(),
                            422,
                            "PREP_METRICS");
                    for (var m : s.path("metrics")) require(m.isObject(), 422, "PREP_METRICS");
                }
                case "pivot" -> {
                    list(s, "keys");
                    require(
                            s.path("columns").isArray() && !s.path("columns").isEmpty(),
                            422,
                            "PREP_COLUMNS");
                    for (var c : s.path("columns")) require(c.isObject(), 422, "PREP_COLUMNS");
                }
                case "unpivot" -> list(s, "columns");
                case "dedupe" -> list(s, "keys");
                case "calculate" -> {
                    require(s.path("expr").isObject(), 422, "PREP_EXPRESSION");
                    checkSyntax(s.path("expr"), 0);
                }
                case "append" -> require(s.path("mapping").isObject(), 422, "PREP_MAPPING");
                case "sort", "clean", "filter" ->
                        require(s.path("field").isTextual(), 422, "PREP_FIELD");
                default -> throw new Problem(422, "PREP_OPERATOR");
            }
        }
    }

    private static void checkSyntax(JsonNode n, int depth) {
        require(depth <= 48, 422, "PREP_EXPRESSION");
        switch (text(n, "kind")) {
            case "number" -> require(n.path("value").isTextual(), 422, "PREP_NUMBER");
            case "measure" -> require(n.path("measure").isTextual(), 422, "PREP_FIELD");
            case "abs", "round" -> checkSyntax(n.path("value"), depth + 1);
            case "if" -> {
                for (String key : List.of("condition", "then", "else"))
                    checkSyntax(n.path(key), depth + 1);
            }
            case "binary" -> {
                checkSyntax(n.path("left"), depth + 1);
                checkSyntax(n.path("right"), depth + 1);
            }
            default -> throw new Problem(422, "PREP_EXPRESSION");
        }
    }

    private static String text(JsonNode n, String k) {
        return n.path(k).asText("");
    }

    private static String id(JsonNode f) {
        return text(f, "id");
    }

    private static boolean numeric(JsonNode f) {
        return Set.of("integer", "decimal").contains(text(f, "type"));
    }

    private static JsonNode field(List<JsonNode> fields, String key) {
        return fields.stream()
                .filter(f -> key.equals(id(f)))
                .findFirst()
                .orElseThrow(() -> new Problem(422, "FIELD"));
    }

    private static void add(
            List<JsonNode> fields, String key, String label, String type, boolean nullable) {
        require(
                key.matches("[A-Za-z][A-Za-z0-9_]{0,63}")
                        && !label.isBlank()
                        && label.length() <= 128
                        && fields.stream().noneMatch(f -> id(f).equals(key)),
                422,
                "COLUMN");
        fields.add(
                JsonNodeFactory.instance
                        .objectNode()
                        .put("id", key)
                        .put("label", label)
                        .put("type", type)
                        .put("nullable", nullable));
    }

    private static List<String> list(JsonNode n, String key) {
        var result = new ArrayList<String>();
        for (var v : n.path(key)) {
            require(
                    v.isTextual() && !v.asText().isBlank() && v.asText().length() <= 128,
                    422,
                    "LIST");
            result.add(v.asText());
        }
        require(
                n.path(key).isArray()
                        && !result.isEmpty()
                        && result.size() <= 64
                        && new HashSet<>(result).size() == result.size(),
                422,
                "LIST");
        return result;
    }

    private void budget(long rows, int width, long cost) {
        remaining -= cost;
        require(
                width > 0
                        && width <= 128
                        && rows <= 50000
                        && rows * width <= 1000000
                        && remaining >= 0,
                413,
                "LIMIT");
    }

    private static SharedRow copy(Map<String, Object> source) {
        var r = new SharedRow();
        r.putAll(source);
        if (source instanceof SharedRow s) r.parts.putAll(s.parts);
        return r;
    }

    private static List<Object> tuple(Map<String, Object> row, List<String> keys) {
        return keys.stream().map(row::get).toList();
    }

    private void stage(
            int i,
            String kind,
            int input,
            int output,
            List<JsonNode> fields,
            List<String> grain,
            List<Map<String, Object>> sample) {
        if (preview) stages.add(new Stage(i, kind, pass, input, output, fields, grain, sample));
    }

    private List<Map<String, Object>> sample() {
        return preview ? table.rows.stream().limit(10).toList() : List.of();
    }

    private Result execute(List<JsonNode> steps, boolean finalOutput) {
        if (steps.isEmpty()) return new Result(table, List.of());
        stage(
                0,
                "source",
                table.rows.size(),
                table.rows.size(),
                table.fields,
                table.grain,
                sample());
        int index = 0;
        try {
            while (index < steps.size()) {
                current = index + 1;
                pass++;
                var step = steps.get(index);
                String kind = text(step, "kind");
                int input = table.rows.size();
                if (sql != null) {
                    var batches = sql.run(table, steps.subList(index, steps.size()));
                    for (var batch : batches) {
                        budget(
                                batch.size(),
                                table.fields.size(),
                                (long) input * table.fields.size());
                        table = new Table(table.fields, table.grain, batch);
                        stage(
                                ++index,
                                text(steps.get(index - 1), "kind"),
                                input,
                                batch.size(),
                                table.fields,
                                table.grain,
                                sample());
                        input = batch.size();
                    }
                    if (!batches.isEmpty()) continue;
                }
                switch (kind) {
                    case "sort" -> {
                        String name = text(step, "field"), direction = text(step, "direction");
                        String type = text(field(table.fields, name), "type");
                        require(Set.of("asc", "desc").contains(direction), 422, "DIRECTION");
                        budget(input, table.fields.size(), (long) input * table.fields.size());
                        var sorted = new ArrayList<>(table.rows);
                        Comparator<Object> cmp = (a, b) -> PreparationSql.compare(a, b, type);
                        sorted.sort(
                                Comparator.comparing(
                                        r -> r.get(name),
                                        Comparator.nullsLast(
                                                direction.equals("asc") ? cmp : cmp.reversed())));
                        table = new Table(table.fields, table.grain, sorted);
                    }
                    case "group", "pivot" -> aggregate(step, kind.equals("pivot"));
                    case "unpivot" -> unpivot(step);
                    case "append" -> append(step);
                    default -> {
                        int start = index;
                        var edits = new ArrayList<Edit>();
                        var fields = table.fields;
                        while (index < steps.size()
                                && Set.of("clean", "filter", "calculate", "dedupe")
                                        .contains(text(steps.get(index), "kind"))) {
                            if (sql != null
                                    && index > start
                                    && Set.of("filter", "dedupe")
                                            .contains(text(steps.get(index), "kind"))) break;
                            current = index + 1;
                            var edit = compile(steps.get(index), fields);
                            edits.add(edit);
                            fields = edit.fields;
                            budget(input, fields.size(), (long) input * fields.size());
                            index++;
                        }
                        require(!edits.isEmpty(), 422, "OPERATOR");
                        apply(steps, start, edits);
                        continue;
                    }
                }
                stage(++index, kind, input, table.rows.size(), table.fields, table.grain, sample());
            }
            if (!finalOutput) return new Result(table, stages);
            current = steps.size();
            var keys = new HashSet<List<Object>>();
            for (var r : table.rows) {
                var key = tuple(r, table.grain);
                require(!key.contains(null) && keys.add(key), 422, "GRAIN");
            }
            return new Result(table, stages);
        } catch (Problem ex) {
            throw new Problem(ex.status, "PREP_" + current + "_" + ex.getMessage());
        } catch (BusinessException | IllegalArgumentException ex) {
            throw new Problem(422, "PREP_" + current + "_VALUE");
        }
    }

    // Fuse successive row operators. Snapshot only the first ten accepted rows at each boundary.
    private void apply(List<JsonNode> steps, int start, List<Edit> edits) {
        var samples = new ArrayList<List<Map<String, Object>>>();
        int[] counts = new int[edits.size() + 1];
        counts[0] = table.rows.size();
        for (var e : edits) samples.add(new ArrayList<>());
        var out = new ArrayList<Map<String, Object>>();
        outer:
        for (var raw : table.rows) {
            var row = copy(raw);
            for (int i = 0; i < edits.size(); i++) {
                current = start + i + 1;
                if (!edits.get(i).apply.test(row)) continue outer;
                counts[i + 1]++;
                if (preview && counts[i + 1] <= 10) samples.get(i).add(new LinkedHashMap<>(row));
            }
            out.add(row);
        }
        for (int i = 0; i < edits.size(); i++)
            stage(
                    start + i + 1,
                    text(steps.get(start + i), "kind"),
                    counts[i],
                    counts[i + 1],
                    edits.get(i).fields,
                    table.grain,
                    samples.get(i));
        table = new Table(edits.getLast().fields, table.grain, out);
    }

    private int validateExpr(JsonNode node, List<JsonNode> fields, int depth) {
        require(depth <= 48, 422, "EXPRESSION");
        return 1
                + switch (text(node, "kind")) {
                    case "number" -> {
                        require(
                                text(node, "value").matches("-?[0-9]{1,38}(\\.[0-9]{1,38})?"),
                                422,
                                "NUMBER");
                        yield 0;
                    }
                    case "measure" -> {
                        require(numeric(field(fields, text(node, "measure"))), 422, "NUMERIC");
                        yield 0;
                    }
                    case "abs", "round" -> validateExpr(node.path("value"), fields, depth + 1);
                    case "binary" ->
                            validateExpr(node.path("left"), fields, depth + 1)
                                    + validateExpr(node.path("right"), fields, depth + 1);
                    case "if" ->
                            validateExpr(node.path("condition"), fields, depth + 1)
                                    + validateExpr(node.path("then"), fields, depth + 1)
                                    + validateExpr(node.path("else"), fields, depth + 1);
                    default -> throw new Problem(422, "EXPRESSION");
                };
    }

    private static Object literal(String value, JsonNode f) {
        if ("boolean".equals(text(f, "type"))) {
            require(Set.of("true", "false").contains(value), 422, "VALUE");
            return Boolean.valueOf(value);
        }
        return DatasetValues.typed(value, text(f, "type"));
    }

    private Edit compile(JsonNode s, List<JsonNode> fields) {
        String kind = text(s, "kind"),
                key = text(s, "field"),
                op = text(s, "op"),
                value = text(s, "value");
        if (kind.equals("calculate")) {
            var next = new ArrayList<>(fields);
            add(next, id(s), text(s, "label"), "decimal", true);
            var expr = s.path("expr");
            int nodes = validateExpr(expr, fields, 0);
            require(nodes <= 256, 422, "EXPRESSION");
            budget(table.rows.size(), next.size(), (long) nodes * table.rows.size());
            var formula = new ReportFormula(expr, policy);
            return new Edit(
                    next,
                    row -> {
                        var v =
                                formula.evaluate(
                                        new ReportFormula.Scope() {
                                            public BigDecimal measure(String id) {
                                                return row.get(id) == null
                                                        ? null
                                                        : new BigDecimal(row.get(id).toString());
                                            }

                                            public List<BigDecimal> resolve(JsonNode n) {
                                                throw new Problem(422, "EXPRESSION");
                                            }
                                        });
                        row.put(id(s), v == null ? null : v.stripTrailingZeros());
                        return true;
                    });
        }
        if (kind.equals("dedupe")) {
            var keys = list(s, "keys");
            keys.forEach(k -> field(fields, k));
            var seen = new HashSet<List<Object>>();
            return new Edit(fields, row -> seen.add(tuple(row, keys)));
        }
        var f = field(fields, key);
        require(value.length() <= 512, 422, "VALUE");
        if (kind.equals("filter")) {
            require(
                    Set.of("eq", "ne", "gt", "ge", "lt", "le", "contains").contains(op),
                    422,
                    "FILTER");
            require(!op.equals("contains") || "string".equals(text(f, "type")), 422, "FILTER");
            Object target = literal(value, f);
            return new Edit(
                    fields,
                    row -> {
                        var v = row.get(key);
                        if (v == null) return false;
                        int cmp =
                                numeric(f)
                                        ? new BigDecimal(v.toString())
                                                .compareTo(new BigDecimal(target.toString()))
                                        : v.toString().compareTo(target.toString());
                        return switch (op) {
                            case "eq" -> cmp == 0;
                            case "ne" -> cmp != 0;
                            case "gt" -> cmp > 0;
                            case "ge" -> cmp >= 0;
                            case "lt" -> cmp < 0;
                            case "le" -> cmp <= 0;
                            default -> v.toString().contains(value);
                        };
                    });
        }
        require(
                Set.of("dropBlank", "fill", "trim", "upper", "lower", "replace").contains(op),
                422,
                "CLEAN");
        if (op.equals("dropBlank"))
            return new Edit(
                    fields, row -> row.get(key) != null && !row.get(key).toString().isBlank());
        boolean fill = op.equals("fill");
        require(fill || "string".equals(text(f, "type")), 422, "TEXT");
        Object replacement = fill ? literal(value, f) : value;
        String find = text(s, "find");
        require(!op.equals("replace") || !find.isEmpty() && find.length() <= 512, 422, "REPLACE");
        return new Edit(
                fields,
                row -> {
                    Object raw = row.get(key);
                    if (raw == null && !fill) return true;
                    String str = Objects.toString(raw, "");
                    Object v =
                            switch (op) {
                                case "trim" -> str.strip();
                                case "upper" -> str.toUpperCase(Locale.ROOT);
                                case "lower" -> str.toLowerCase(Locale.ROOT);
                                case "replace" -> {
                                    require(
                                            (long) str.length() * Math.max(1, value.length())
                                                    <= 1000000,
                                            413,
                                            "LIMIT");
                                    yield str.replace(find, value);
                                }
                                default -> str.isBlank() ? replacement : raw;
                            };
                    if (!Objects.equals(raw, v)) {
                        require(!row.parts.containsKey(key), 422, "STATE");
                        require(v.toString().length() <= 32768, 413, "LIMIT");
                        budget(0, 1, v.toString().length());
                        row.put(key, v);
                    }
                    return true;
                });
    }

    private void aggregate(JsonNode s, boolean pivot) {
        var keys = list(s, "keys");
        var fields = new ArrayList<JsonNode>();
        for (var k : keys) {
            var f = field(table.fields, k);
            fields.add(
                    ((com.fasterxml.jackson.databind.node.ObjectNode) f.deepCopy())
                            .put("nullable", false));
        }
        var metrics = new ArrayList<Metric>();
        var slots = new HashMap<String, Metric>();
        var axis = text(s, "axis");
        if (pivot) {
            field(table.fields, axis);
            require(!keys.contains(axis), 422, "AXIS");
        }
        var defs = s.path(pivot ? "columns" : "metrics");
        require(defs.isArray() && defs.size() > 0 && defs.size() <= 64, 422, "METRICS");
        for (var m : defs) {
            var spec = pivot ? s : m;
            String key = text(spec, "field"), op = text(spec, "op");
            require(
                    Set.of("sum", "avg", "min", "max", "count", "distinct").contains(op),
                    422,
                    "AGGREGATION");
            var f = field(table.fields, key);
            require(numeric(f) || op.equals("count") || op.equals("distinct"), 422, "NUMERIC");
            var metric = new Metric(key, id(m), op);
            if (pivot) {
                var v = text(m, "value");
                require(!v.isBlank() && slots.put(v, metric) == null, 422, "CATEGORY");
            }
            add(fields, id(m), text(m, pivot ? "value" : "label"), "decimal", true);
            metrics.add(metric);
        }
        var groups = new LinkedHashMap<List<Object>, Map<String, SharedRow.Part>>();
        budget(
                0,
                fields.size(),
                (long) table.rows.size() * (keys.size() + (pivot ? 1 : metrics.size())));
        for (var row : table.rows) {
            var key = tuple(row, keys);
            require(!key.contains(null), 422, "NULL_KEY");
            var group = groups.computeIfAbsent(key, k -> new HashMap<>());
            budget(groups.size(), fields.size(), 0);
            if (pivot) {
                var value = row.get(axis);
                var metric =
                        slots.get(
                                value instanceof BigDecimal n
                                        ? n.toPlainString()
                                        : Objects.toString(value, ""));
                require(metric != null, 422, "CATEGORY");
                collect(group, metric, row);
            } else for (var m : metrics) collect(group, m, row);
        }
        var rows = new ArrayList<Map<String, Object>>();
        groups.forEach(
                (key, group) -> {
                    var row = new SharedRow();
                    for (int i = 0; i < keys.size(); i++) row.put(keys.get(i), key.get(i));
                    for (var m : metrics) {
                        var part = group.get(m.output);
                        if (part == null) row.put(m.output, null);
                        else row.bind(m.output, part, false);
                    }
                    rows.add(row);
                });
        table = new Table(fields, keys, rows);
    }

    private static void collect(
            Map<String, SharedRow.Part> group, Metric m, Map<String, Object> row) {
        Object value = row.get(m.input);
        var state = row instanceof SharedRow r ? r.parts.get(m.input) : null;
        if (state != null
                && m.op.equals("sum")
                && !Set.of("sum", "count", "metric", "countRows").contains(state.op)) {
            var target = group.computeIfAbsent(m.output, k -> new SharedRow.Part(state.op));
            require(target.op.equals(state.op), 422, "STATE");
            target.merge(state);
        } else if (value != null || !m.op.equals("sum")) {
            var target = group.computeIfAbsent(m.output, k -> new SharedRow.Part(m.op));
            require(target.op.equals(m.op), 422, "STATE");
            target.add(m.op.equals("count") && value != null ? 1 : value);
        }
    }

    private void unpivot(JsonNode s) {
        var columns = list(s, "columns");
        var grain = new ArrayList<>(table.grain);
        var fields = new ArrayList<>(table.fields);
        String type = text(field(fields, columns.getFirst()), "type");
        for (var name : columns) {
            var f = field(fields, name);
            require(!grain.contains(name) && type.equals(text(f, "type")), 422, "UNPIVOT");
            fields.remove(f);
        }
        String axis = text(s, "axis"), value = id(s);
        add(fields, axis, axis, "string", false);
        add(fields, value, text(s, "label"), type, true);
        grain.add(axis);
        require(grain.size() <= 64, 422, "GRAIN");
        long size = (long) table.rows.size() * columns.size();
        budget(size, fields.size(), size * table.fields.size());
        var rows = new ArrayList<Map<String, Object>>();
        var ops = new HashSet<String>();
        for (var raw : table.rows) {
            var base = copy(raw);
            for (var name : columns) {
                base.remove(name);
                base.parts.remove(name);
            }
            for (var name : columns) {
                var v = raw.get(name);
                if (v == null && s.path("dropNull").asBoolean()) continue;
                var row = copy(base);
                row.put(axis, name);
                row.put(value, v);
                if (raw instanceof SharedRow original && original.parts.containsKey(name)) {
                    var p = original.parts.get(name);
                    row.parts.put(value, p);
                    ops.add(p.op);
                } else if (v != null) ops.add("sum");
                rows.add(row);
            }
        }
        require(ops.size() <= 1, 422, "STATE");
        table = new Table(fields, grain, rows);
    }

    private void append(JsonNode s) {
        var source = sources.get(text(s, "dataset"));
        require(source != null, 422, "SOURCE");
        var mapping = s.path("mapping");
        require(mapping.isObject() && mapping.size() == table.fields.size(), 422, "MAPPING");
        var keys = new LinkedHashMap<String, String>();
        for (var f : table.fields) {
            var key = text(mapping, id(f));
            require(
                    text(field(source.fields, key), "type").equals(text(f, "type")),
                    422,
                    "MAPPING");
            keys.put(id(f), key);
        }
        long count = (long) table.rows.size() + source.rows.size();
        budget(count, keys.size(), count * keys.size());
        var rows = new ArrayList<Map<String, Object>>();
        for (var row : table.rows) {
            if (row instanceof SharedRow shared)
                for (var part : shared.parts.values())
                    require(
                            Set.of("sum", "countRows", "count", "metric").contains(part.op),
                            422,
                            "STATE");
            rows.add(new LinkedHashMap<>(row));
        }
        for (var raw : source.rows) {
            var row = new SharedRow();
            for (var f : table.fields) {
                Object v = raw.get(keys.get(id(f)));
                require(v != null || f.path("nullable").asBoolean(), 422, "NULL_FIELD");
                row.put(id(f), v);
            }
            rows.add(row);
        }
        table = new Table(table.fields, table.grain, rows);
    }
}

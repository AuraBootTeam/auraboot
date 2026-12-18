package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.*;
import java.util.*;
import java.util.function.Function;

/** Typed, closed DSL expressions. No expression text is sent to an interpreter or database. */
public final class ReportFormula {
    interface Scope {
        BigDecimal measure(String id);

        List<BigDecimal> resolve(JsonNode selection);

        // A direct cell alias can carry a text category across sheets. Numeric
        // operations and reductions still use the numeric projection.
        default List<?> directValues(JsonNode selection) {
            return resolve(selection);
        }

        default Lookup.Table table(JsonNode selection) {
            throw new IllegalArgumentException("GRID_REQUIRED");
        }

        default void trace(String pointer, String operator, Object value) {}
    }

    private record Node(boolean predicate, Function<Scope, Object> run) {
        BigDecimal number(Scope s) {
            var v = run.apply(s);
            check(v == null || v instanceof BigDecimal, "NUMERIC_REQUIRED");
            return (BigDecimal) v;
        }
    }

    private final MathContext math;
    private final boolean strict;
    private final Node root;
    private int size;
    private final List<JsonNode> selections = new ArrayList<>();
    private final Map<JsonNode, Integer> indices = new IdentityHashMap<>();

    private final Set<JsonNode> matrices = Collections.newSetFromMap(new IdentityHashMap<>());

    boolean matrix(JsonNode ref) {
        return matrices.contains(ref);
    }

    int index(JsonNode ref) {
        return indices.get(ref);
    }

    JsonNode selection(int index) {
        return selections.get(index);
    }

    ReportFormula(JsonNode expression, JsonNode policy) {
        this(expression, policy, false);
    }

    public static void validateCondition(JsonNode expr) {
        new ReportFormula(expr, expr, true);
    }

    boolean test(Scope scope) {
        return Boolean.TRUE.equals(root.run.apply(scope));
    }

    ReportFormula(JsonNode expression, JsonNode policy, boolean condition) {
        math =
                new MathContext(
                        38,
                        "halfEven".equals(policy.path("rounding").asText())
                                ? RoundingMode.HALF_EVEN
                                : RoundingMode.HALF_UP);
        strict = "error".equals(policy.path("divisionByZero").asText());
        root = compile(expression, 0, "");
        check(root.predicate == condition, condition ? "CONDITION_TYPE" : "RESULT_TYPE");
    }

    Object cellValue(Scope scope) {
        return root.run.apply(scope);
    }

    public static void validateCell(JsonNode expr) {
        new ReportFormula(expr, expr);
    }

    BigDecimal evaluate(Scope scope) {
        return root.number(scope);
    }

    private Node compile(JsonNode expr, int depth, String pointer) {
        String kind = expr.path("kind").asText();
        if ("cell".equals(kind) || "reduce".equals(kind)) {
            var selection = "cell".equals(kind) ? expr : expr.path("over");
            indices.put(selection, selections.size());
            selections.add(selection);
        }
        var node = instruction(expr, depth, pointer);
        String op = expr.path("op").asText(kind);
        return new Node(
                node.predicate,
                s -> {
                    Object value = node.run.apply(s);
                    s.trace(pointer, op, value);
                    return value;
                });
    }

    private Node arrayInput(JsonNode ref, int depth, String pointer) {
        if (ref.path("kind").asText().equals("array")) return compile(ref, depth + 1, pointer);
        indices.put(ref, selections.size());
        selections.add(ref);
        matrices.add(ref);
        return new Node(false, s -> s.table(ref));
    }

    private Node scalar(JsonNode n, int depth, String pointer) {
        if ("literal".equals(n.path("kind").asText()))
            return new Node(false, s -> n.path("text").asText());
        if ("cell".equals(n.path("kind").asText())) {
            var ref = arrayInput(n, depth, pointer);
            return new Node(
                    false,
                    s -> {
                        var values = ((Lookup.Table) ref.run.apply(s)).values();
                        check(values.size() == 1, "MULTIPLE_CELL_VALUES");
                        return values.getFirst();
                    });
        }
        return compile(n, depth + 1, pointer);
    }

    private Node instruction(JsonNode expr, int depth, String pointer) {
        check(depth <= 64 && ++size <= 2048, "FORMULA_LIMIT");
        String op = expr.path("op").asText();
        return switch (expr.path("kind").asText()) {
            case "array" -> {
                var input = arrayInput(expr.path("input"), depth, pointer + "/input");
                if (!op.equals("filter"))
                    yield new Node(
                            false,
                            s -> ArrayFunctions.transform(expr, (Lookup.Table) input.run.apply(s)));
                check(expr.has("criterion") == expr.has("compare"), "FILTER_CRITERION");
                var mask = arrayInput(expr.path("include"), depth, pointer + "/include");
                var criterion =
                        expr.has("criterion")
                                ? scalar(expr.path("criterion"), depth, pointer + "/criterion")
                                : null;
                var fallback =
                        expr.has("fallback")
                                ? scalar(expr.path("fallback"), depth, pointer + "/fallback")
                                : null;
                yield new Node(
                        false,
                        s ->
                                ArrayFunctions.filter(
                                        (Lookup.Table) input.run.apply(s),
                                        (Lookup.Table) mask.run.apply(s),
                                        expr.path("compare").asText(),
                                        criterion == null ? null : criterion.run.apply(s),
                                        fallback == null ? null : () -> fallback.run.apply(s)));
            }
            case "lookup" -> {
                var args = expr.path("args");
                Lookup.validate(op, args.size());
                var nodes = new ArrayList<Node>();
                for (int i = 0; i < args.size(); i++) {
                    var arg = args.get(i);
                    var kind = arg.path("kind").asText();
                    if (Lookup.array(op, i) || kind.equals("cell")) {
                        check(kind.equals("range") || kind.equals("cell"), "LOOKUP_RANGE");
                        indices.put(arg, selections.size());
                        selections.add(arg);
                        boolean array = Lookup.array(op, i);
                        if (array) matrices.add(arg);
                        nodes.add(
                                new Node(
                                        false,
                                        s -> {
                                            var table = s.table(arg);
                                            if (array) return table;
                                            check(
                                                    table.values().size() <= 1,
                                                    "MULTIPLE_CELL_VALUES");
                                            return table.values().isEmpty()
                                                    ? null
                                                    : table.values().getFirst();
                                        }));
                    } else if (kind.equals("omitted")) {
                        check(op.equals("xlookup") && (i == 3 || i == 4), "LOOKUP_ARGUMENT");
                        if (i == 4) nodes.add(new Node(false, s -> BigDecimal.ZERO));
                        else
                            nodes.add(
                                    new Node(
                                            false,
                                            s -> {
                                                check(false, "NOT_FOUND");
                                                return null;
                                            }));
                    } else if (kind.equals("literal") && arg.has("operand")) {
                        String prefix = arg.path("text").asText();
                        check(
                                op.equals("sumifs")
                                        && i % 2 == 0
                                        && Set.of(">", ">=", "<", "<=", "=", "<>").contains(prefix),
                                "LOOKUP_ARGUMENT");
                        var ref = arg.path("operand");
                        indices.put(ref, selections.size());
                        selections.add(ref);
                        nodes.add(
                                new Node(
                                        false,
                                        s -> {
                                            var values = s.table(ref).values();
                                            check(values.size() <= 1, "MULTIPLE_CELL_VALUES");
                                            Object value =
                                                    values.isEmpty() ? null : values.getFirst();
                                            return prefix
                                                    + (value instanceof BigDecimal decimal
                                                            ? decimal.toPlainString()
                                                            : Objects.toString(value, ""));
                                        }));
                    } else if (kind.equals("literal"))
                        nodes.add(new Node(false, s -> arg.path("text").asText()));
                    else {
                        var child = compile(arg, depth + 1, pointer + "/args/" + i);
                        check(!child.predicate, "LOOKUP_ARGUMENT");
                        nodes.add(child);
                    }
                }
                yield new Node(
                        false,
                        s -> Lookup.apply(op, nodes.size(), i -> nodes.get(i).run.apply(s), math));
            }
            case "number" -> {
                var literal = new BigDecimal(expr.path("value").asText());
                check(
                        literal.precision() <= 38 && Math.abs((long) literal.scale()) <= 128,
                        "DECIMAL_LIMIT");
                yield new Node(false, s -> literal);
            }
            case "measure" -> new Node(false, s -> s.measure(expr.path("measure").asText()));
            case "cell" ->
                    expr.path("spill").asBoolean()
                            ? new Node(false, s -> s.table(expr))
                            : new Node(
                                    false,
                                    s -> {
                                        var values =
                                                depth == 0 ? s.directValues(expr) : s.resolve(expr);
                                        check(values.size() <= 1, "MULTIPLE_CELL_VALUES");
                                        return values.isEmpty() ? null : values.getFirst();
                                    });
            case "reduce" -> new Node(false, s -> reduce(s.resolve(expr.path("over")), op));
            case "if" -> {
                var test = compile(expr.path("condition"), depth + 1, pointer + "/condition");
                var yes = compile(expr.path("then"), depth + 1, pointer + "/then");
                var no = compile(expr.path("else"), depth + 1, pointer + "/else");
                check(test.predicate && yes.predicate == no.predicate, "IF_TYPE");
                yield new Node(
                        yes.predicate,
                        s -> (Boolean.TRUE.equals(test.run.apply(s)) ? yes : no).run.apply(s));
            }
            case "abs", "round" -> {
                var n = compile(expr.path("value"), depth + 1, pointer + "/value");
                check(!n.predicate, "NUMERIC_REQUIRED");
                int scale = expr.path("scale").asInt();
                check(Math.abs((long) scale) <= 38, "DECIMAL_LIMIT");
                yield new Node(
                        false,
                        s -> {
                            var v = n.number(s);
                            if (v == null) return null;
                            return "abs".equals(expr.path("kind").asText())
                                    ? v.abs(math)
                                    : v.setScale(scale, math.getRoundingMode());
                        });
            }
            case "binary" -> {
                var a = compile(expr.path("left"), depth + 1, pointer + "/left");
                var b = compile(expr.path("right"), depth + 1, pointer + "/right");
                check(!a.predicate && !b.predicate, "NUMERIC_REQUIRED");
                boolean comparison = Set.of("eq", "ne", "lt", "le", "gt", "ge").contains(op);
                check(
                        comparison || Set.of("add", "sub", "mul", "div").contains(op),
                        "FORMULA_OPERATOR");
                yield new Node(comparison, s -> binary(a.number(s), b.number(s), op));
            }
            default -> throw new IllegalArgumentException("FORMULA_NODE");
        };
    }

    private Object binary(BigDecimal a, BigDecimal b, String op) {
        if (a == null || b == null) return null;
        Object value =
                switch (op) {
                    case "add" -> a.add(b, math);
                    case "sub" -> a.subtract(b, math);
                    case "mul" -> a.multiply(b, math);
                    case "div" -> {
                        check(b.signum() != 0 || !strict, "DIV_ZERO");
                        yield b.signum() == 0 ? null : a.divide(b, math);
                    }
                    case "eq" -> a.compareTo(b) == 0;
                    case "ne" -> a.compareTo(b) != 0;
                    case "lt" -> a.compareTo(b) < 0;
                    case "le" -> a.compareTo(b) <= 0;
                    case "gt" -> a.compareTo(b) > 0;
                    case "ge" -> a.compareTo(b) >= 0;
                    default -> throw new IllegalArgumentException("FORMULA_OPERATOR");
                };
        if (value instanceof BigDecimal n)
            check(Math.abs((long) n.scale()) <= 512, "DECIMAL_LIMIT");
        return value;
    }

    private BigDecimal reduce(List<BigDecimal> values, String op) {
        var items = values.stream().filter(Objects::nonNull).toList();
        if ("count".equals(op)) return BigDecimal.valueOf(items.size());
        if (items.isEmpty()) return null;
        if ("min".equals(op)) return Collections.min(items);
        if ("max".equals(op)) return Collections.max(items);
        var sum = items.stream().reduce(BigDecimal.ZERO, (a, b) -> a.add(b, math));
        return "avg".equals(op) ? sum.divide(BigDecimal.valueOf(items.size()), math) : sum;
    }
}

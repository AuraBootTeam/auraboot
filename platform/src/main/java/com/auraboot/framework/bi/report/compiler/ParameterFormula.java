package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;
import java.util.regex.Pattern;

/** Decimal-only defaults. Parse all branches, evaluate conditional branches lazily. */
final class ParameterFormula {
    private static final Pattern TOKEN =
            Pattern.compile("[A-Za-z][A-Za-z0-9_]*|-?[0-9]+(?:[.][0-9]+)?|[^ ]");
    private static final Set<String> BINARY =
            Set.of("ADD", "SUB", "MUL", "DIV", "MIN", "MAX", "ROUND", "COALESCE");
    private static final BigDecimal LIMIT = BigDecimal.TEN.pow(38);
    private final List<String> tokens;
    private int pos;
    private final Set<String> refs = new LinkedHashSet<>();
    private final Expr root;

    private interface Expr {
        BigDecimal eval(Map<String, JsonNode> values);
    }

    private static void check(boolean ok) {
        require(ok, "PARAMETER_FORMULA", "/parameters");
    }

    ParameterFormula(String text) {
        check(text.length() <= 512);
        tokens = TOKEN.matcher(text).results().map(r -> r.group()).toList();
        check(tokens.size() <= 256);
        root = parse(0);
        check(pos == tokens.size());
    }

    Set<String> sources() {
        return Set.copyOf(refs);
    }

    String evaluate(Map<String, JsonNode> values) {
        var n = root.eval(values);
        return n == null ? null : n.stripTrailingZeros().toPlainString();
    }

    private String take() {
        check(pos < tokens.size());
        return tokens.get(pos++);
    }

    private static BigDecimal bounded(BigDecimal v) {
        check(v.abs().compareTo(LIMIT) < 0 && v.stripTrailingZeros().scale() <= 18);
        return v.stripTrailingZeros();
    }

    private Expr parse(int depth) {
        check(depth <= 12);
        var op = take();
        if (op.equals("$")) {
            var name = take();
            check(name.matches("[A-Za-z][A-Za-z0-9_]{0,63}"));
            refs.add(name);
            return values -> {
                var v = values.get(name);
                if (v == null || v.isNull() || v.isMissingNode() || v.asText().isEmpty())
                    return null;
                check(v.asText().matches("-?[0-9]{1,38}([.][0-9]{1,18})?"));
                return bounded(new BigDecimal(v.asText()));
            };
        }
        if (op.matches("-?[0-9]{1,38}([.][0-9]{1,18})?")) return values -> new BigDecimal(op);
        boolean conditional = op.equals("IFGT");
        check((conditional || BINARY.contains(op)) && take().equals("("));
        var args = new ArrayList<Expr>();
        for (int i = 0; i < (conditional ? 4 : 2); i++) {
            if (i > 0) check(take().equals(","));
            args.add(parse(depth + 1));
        }
        check(take().equals(")"));
        return values -> {
            var a = args.get(0).eval(values);
            if (op.equals("COALESCE")) return a == null ? args.get(1).eval(values) : a;
            if (a == null) return null;
            var b = args.get(1).eval(values);
            if (b == null) return null;
            return switch (op) {
                case "IFGT" -> args.get(a.compareTo(b) > 0 ? 2 : 3).eval(values);
                case "ADD" -> bounded(a.add(b));
                case "SUB" -> bounded(a.subtract(b));
                case "MUL" -> bounded(a.multiply(b));
                case "DIV" -> {
                    check(b.signum() != 0);
                    yield bounded(a.divide(b, 18, RoundingMode.HALF_UP));
                }
                case "MIN" -> a.min(b);
                case "MAX" -> a.max(b);
                case "ROUND" -> {
                    check(
                            b.stripTrailingZeros().scale() <= 0
                                    && b.signum() >= 0
                                    && b.compareTo(BigDecimal.valueOf(18)) <= 0);
                    yield bounded(a.setScale(b.intValueExact(), RoundingMode.HALF_UP));
                }
                default -> throw new IllegalStateException();
            };
        };
    }
}

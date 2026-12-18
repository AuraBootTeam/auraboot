package com.auraboot.framework.bi.report.dataset;

import java.math.BigDecimal;
import java.math.MathContext;
import java.util.*;

/** Carry mergeable state through projection without adding columns to the public result. */
public final class SharedRow extends LinkedHashMap<String, Object> {
    boolean requiresExactLevel;

    public boolean requiresExactLevel() {
        return requiresExactLevel;
    }

    final Map<String, Part> parts = new HashMap<>();

    public static final class Part {
        final String op;
        BigDecimal numerator = BigDecimal.ZERO, denominator = BigDecimal.ZERO;
        BigDecimal bound;
        Set<Object> keys;

        public Part(String op) {
            this.op = op;
        }

        public void add(Object value) {
            if (value == null) return;
            if (op.equals("distinct")) {
                if (keys == null) keys = new HashSet<>();
                keys.add(value);
                return;
            }
            var n = new BigDecimal(value.toString());
            numerator = numerator.add(n);
            denominator = denominator.add(BigDecimal.ONE);
            if (op.equals("min") || op.equals("max"))
                bound = bound == null ? n : op.equals("min") ? bound.min(n) : bound.max(n);
        }

        // Snapshot dates use epoch days so bound survives both binary spill and typed shuffle.
        public void observe(Object value, Object basis) {
            if (value == null || basis == null) return;
            var n = new BigDecimal(value.toString());
            if ("weighted".equals(op)) {
                var w = new BigDecimal(basis.toString());
                numerator = numerator.add(n.multiply(w));
                denominator = denominator.add(w);
            } else {
                var date = java.time.LocalDate.parse(basis.toString());
                snapshot(BigDecimal.valueOf(date.toEpochDay()), n);
            }
        }

        private void snapshot(BigDecimal day, BigDecimal amount) {
            if (day == null) return;
            int c = bound == null ? 0 : day.compareTo(bound);
            if (bound == null || ("opening".equals(op) ? c < 0 : c > 0)) {
                bound = day;
                numerator = amount;
            } else if (c == 0) numerator = numerator.add(amount);
        }

        void merge(Part p) {
            if ("opening".equals(op) || "closing".equals(op)) {
                snapshot(p.bound, p.numerator);
                return;
            }
            if (p.keys != null) p.keys.forEach(this::add);
            else if (p.bound != null) add(p.bound);
            else {
                numerator = numerator.add(p.numerator);
                denominator = denominator.add(p.denominator);
            }
        }

        public BigDecimal value() {
            return switch (op) {
                case "opening", "closing" -> bound == null ? null : numerator;
                case "avg", "ratio", "weighted" ->
                        denominator.signum() == 0
                                ? null
                                : numerator.divide(denominator, MathContext.DECIMAL128);
                case "distinct" -> BigDecimal.valueOf(keys == null ? 0 : keys.size());
                case "min", "max" -> bound;
                default -> numerator;
            };
        }
    }

    public void bind(String id, Part p, boolean fill) {
        parts.put(id, p);
        var value = p.value();
        put(id, fill && value == null ? BigDecimal.ZERO : value);
    }

    public void ratio(String id, String left, String right) {
        var p = new Part("ratio");
        if (get(left) != null) p.numerator = new BigDecimal(get(left).toString());
        if (get(right) != null) p.denominator = new BigDecimal(get(right).toString());
        bind(id, p, false);
    }

    static Map<String, Object> projection(Map<String, Object> raw) {
        if (!(raw instanceof SharedRow source)) return new LinkedHashMap<>();
        var copy = new SharedRow();
        copy.parts.putAll(source.parts);
        return copy;
    }
}

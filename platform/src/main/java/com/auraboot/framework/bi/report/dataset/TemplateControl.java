package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import java.math.*;
import java.util.*;

/**
 * Independent fold over all authorized observations, without the report reducer or preview sample.
 */
public record TemplateControl(
        int groups, int missing, int negative, String expected, String method) {
    static BigDecimal fold(List<Map<String, Object>> rows, String field, String op) {
        require(Set.of("sum", "avg", "min", "max").contains(op), 422, "CONTROL_OP");
        var parts =
                rows.stream()
                        .filter(SharedRow.class::isInstance)
                        .map(SharedRow.class::cast)
                        .map(r -> r.parts.get(field))
                        .filter(Objects::nonNull)
                        .toList();
        if ("sum".equals(op) && !parts.isEmpty()) {
            var method = parts.getFirst().op;
            require(parts.stream().allMatch(p -> p.op.equals(method)), 422, "CONTROL_MIX");
            if (Set.of("weighted", "ratio", "avg").contains(method)) {
                var denominator =
                        parts.stream()
                                .map(p -> p.denominator)
                                .reduce(BigDecimal.ZERO, BigDecimal::add);
                var numerator =
                        parts.stream()
                                .map(p -> p.numerator)
                                .reduce(BigDecimal.ZERO, BigDecimal::add);
                return denominator.signum() == 0
                        ? null
                        : numerator.divide(denominator, MathContext.DECIMAL128);
            }
            if (Set.of("opening", "closing", "min", "max").contains(method)) {
                var bounds = parts.stream().map(p -> p.bound).filter(Objects::nonNull);
                var bound =
                        (Set.of("opening", "min").contains(method)
                                        ? bounds.min(BigDecimal::compareTo)
                                        : bounds.max(BigDecimal::compareTo))
                                .orElse(null);
                if (bound == null || Set.of("min", "max").contains(method)) return bound;
                return parts.stream()
                        .filter(p -> p.bound != null && bound.compareTo(p.bound) == 0)
                        .map(p -> p.numerator)
                        .reduce(BigDecimal.ZERO, BigDecimal::add);
            }
            if ("distinct".equals(method))
                return BigDecimal.valueOf(
                        parts.stream()
                                .filter(p -> p.keys != null)
                                .flatMap(p -> p.keys.stream())
                                .distinct()
                                .count());
        }
        var numbers =
                rows.stream()
                        .map(r -> r.get(field))
                        .filter(Objects::nonNull)
                        .map(v -> new BigDecimal(v.toString()))
                        .toList();
        var sum = numbers.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
        return switch (op) {
            case "avg" ->
                    numbers.isEmpty()
                            ? null
                            : sum.divide(
                                    BigDecimal.valueOf(numbers.size()), MathContext.DECIMAL128);
            case "min" -> numbers.stream().min(BigDecimal::compareTo).orElse(null);
            case "max" -> numbers.stream().max(BigDecimal::compareTo).orElse(null);
            default -> sum;
        };
    }

    private static void verify(Map<String, BigDecimal> actual, BigDecimal control, int count) {
        var value = actual.get("indicator");
        require(
                actual.containsKey("indicator")
                        && (control == null
                                ? value == null
                                : value != null && value.compareTo(control) == 0)
                        && BigDecimal.valueOf(count)
                                        .compareTo(actual.getOrDefault("entries", BigDecimal.ZERO))
                                == 0,
                409,
                "CONTROL_DIFFERENCE");
    }

    public static TemplateControl check(
            List<Map<String, Object>> rows,
            String dimension,
            String metric,
            String op,
            DatasetEngine.Preview result) {
        Map<Object, List<Map<String, Object>>> groups = new LinkedHashMap<>();
        int missing = 0, negative = 0;
        String method = op;
        for (var row : rows) {
            groups.computeIfAbsent(row.get(dimension), k -> new ArrayList<>()).add(row);
            if (row.get(metric) == null) missing++;
            else if (new BigDecimal(row.get(metric).toString()).signum() < 0) negative++;
            if ("sum".equals(op) && row instanceof SharedRow sr && sr.parts.containsKey(metric))
                method = sr.parts.get(metric).op;
        }
        for (var group : result.groups()) {
            require(group.key().size() == 1, 422, "CONTROL_AXIS");
            var subset = groups.remove(group.key().getFirst());
            require(subset != null, 409, "CONTROL_GROUP");
            verify(group.values(), fold(subset, metric, op), subset.size());
        }
        var expected = fold(rows, metric, op);
        require(groups.isEmpty() && expected != null, 409, "CONTROL_INCOMPLETE");
        verify(result.totals(), expected, rows.size());
        return new TemplateControl(
                result.groups().size(),
                missing,
                negative,
                expected.setScale(2, RoundingMode.HALF_UP).toPlainString(),
                method);
    }
}

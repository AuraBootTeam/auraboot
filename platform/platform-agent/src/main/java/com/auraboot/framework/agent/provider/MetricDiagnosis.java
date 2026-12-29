package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedAggregation.*;

import java.math.BigDecimal;
import java.util.*;

/**
 * Attribute additive changes only within a matched population. No imputation or causal inference.
 */
final class MetricDiagnosis {
    private MetricDiagnosis() {}

    record Change(String group, BigDecimal current, BigDecimal prior, BigDecimal delta) {}

    static Map<String, Object> explain(
            List<Group> groups,
            List<Measure> measures,
            List<MetricFormula> formulas,
            Map<?, ?> plan) {
        if (plan.containsKey("having") || plan.containsKey("limit") || plan.containsKey("missing"))
            return Map.of();
        for (var formula : formulas) {
            if (!Set.of("growth", "delta").contains(formula.op())) continue;
            int a = formula.numerator(), b = formula.denominator();
            if (!Set.of("count", "sum").contains(measures.get(a).op())) continue;
            var specs = (List<?>) plan.get("metrics");
            var left = new HashMap<>((Map<?, ?>) specs.get(a));
            var right = new HashMap<>((Map<?, ?>) specs.get(b));
            left.remove("alias");
            right.remove("alias");
            if (!(left.remove("period") instanceof Map<?, ?> recent)
                    || !(right.remove("period") instanceof Map<?, ?> prior)
                    || !left.equals(right)) continue;
            var first = new HashMap<>((Map<?, ?>) recent);
            var second = new HashMap<>((Map<?, ?>) prior);
            int from = first.remove("offset") instanceof Number n ? n.intValue() : 0;
            int to = second.remove("offset") instanceof Number n ? n.intValue() : 0;
            if (from <= to || !first.equals(second)) continue;
            return compare(groups, a, b);
        }
        return Map.of();
    }

    static Map<String, Object> compare(List<Group> groups, int a, int b) {
        var changes = new ArrayList<Change>();
        for (var group : groups) {
            var x = group.cells().get(a);
            var y = group.cells().get(b);
            if (x == null || y == null) continue;
            changes.add(
                    new Change(group.title(), x.value(), y.value(), x.value().subtract(y.value())));
        }
        if (changes.isEmpty()) return Map.of();
        var center = median(changes.stream().map(Change::delta).toList());
        var deviation =
                median(changes.stream().map(c -> c.delta().subtract(center).abs()).toList());
        var prior = changes.stream().map(Change::prior).reduce(BigDecimal.ZERO, BigDecimal::add);
        var current =
                changes.stream().map(Change::current).reduce(BigDecimal.ZERO, BigDecimal::add);
        var total = current.subtract(prior);
        changes.sort(
                Comparator.comparing((Change x) -> x.delta().abs())
                        .reversed()
                        .thenComparing(Change::group));
        var details =
                changes.stream()
                        .limit(10)
                        .map(
                                c ->
                                        Map.of(
                                                "group",
                                                c.group(),
                                                "delta",
                                                display(c.delta()),
                                                "prior",
                                                display(c.prior()),
                                                "current",
                                                display(c.current()),
                                                "outlier",
                                                changes.size() >= 5
                                                        && c.delta()
                                                                        .subtract(center)
                                                                        .abs()
                                                                        .compareTo(
                                                                                deviation.multiply(
                                                                                        BigDecimal
                                                                                                .valueOf(
                                                                                                        3)))
                                                                > 0))
                        .toList();
        String baseline =
                changes.size() < 5
                        ? "可比组不足 5 组，不判定异常。"
                        : "变化量中位数 "
                                + display(center)
                                + "，偏离中位数超过 3 倍绝对偏差中位数（"
                                + display(deviation)
                                + "）标为异常。";
        String summary =
                "第"
                        + (b + 1)
                        + "项至第"
                        + (a + 1)
                        + "项，"
                        + changes.size()
                        + " 个可比组从 "
                        + display(prior)
                        + " 变为 "
                        + display(current)
                        + "，净变化 "
                        + display(total)
                        + "。缺少任一期的 "
                        + (groups.size() - changes.size())
                        + " 组不参与比较。"
                        + baseline;
        return Map.of(
                "summary",
                summary,
                "details",
                details,
                "note",
                "按变化绝对值列出前 10 组。贡献只反映数值变化，不能证明原因。建议核对原始记录、发生时间和补录情况。");
    }

    private static String display(BigDecimal n) {
        return n.stripTrailingZeros().toPlainString();
    }

    private static BigDecimal median(List<BigDecimal> numbers) {
        var ordered = numbers.stream().sorted().toList();
        return ordered.get((ordered.size() - 1) / 2)
                .add(ordered.get(ordered.size() / 2))
                .divide(BigDecimal.valueOf(2));
    }
}

package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedAggregation.Cell;
import com.auraboot.framework.agent.provider.RelatedAggregation.Measure;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** Formulas reference only validated base measures. Never evaluate text or divide rounded display values. */
record MetricFormula(String op, int numerator, int denominator) {
    static List<MetricFormula> parse(Map<?, ?> plan, List<Measure> measures) {
        if (!plan.containsKey("formulas")) {
            return List.of();
        }
        if (!(plan.get("formulas") instanceof List<?> items) || items.isEmpty() || items.size() > 4
                || plan.containsKey("missing")) {
            throw unavailable();
        }
        return items.stream().map(item -> parseOne(item, measures)).toList();
    }

    private static MetricFormula parseOne(Object raw, List<Measure> measures) {
        if (!(raw instanceof Map<?, ?> item) || !item.keySet().equals(Set.of("op", "numerator", "denominator"))
                || !(item.get("op") instanceof String op) || !Set.of("percent", "ratio", "growth", "delta").contains(op)) {
            throw unavailable();
        }
        int a = RelatedAggregation.number(item.get("numerator")).intValueExact() - 1;
        int b = RelatedAggregation.number(item.get("denominator")).intValueExact() - 1;
        if (a < 0 || b < 0 || a == b || a >= measures.size() || b >= measures.size()) {
            throw unavailable();
        }
        var left = measures.get(a);
        var right = measures.get(b);
        if (!"ratio".equals(op) && (!left.op().equals(right.op())
                || !left.path().equals(right.path()) || !left.field().equals(right.field()))) {
            throw unavailable();
        }
        return new MetricFormula(op, a, b);
    }

    Cell evaluate(List<Cell> cells) {
        Cell a = cells.get(numerator);
        Cell b = cells.get(denominator);
        if (a == null || b == null || !"delta".equals(op) && b.value().signum() == 0) {
            return null;
        }
        BigDecimal x = a.value().multiply(b.denominator());
        BigDecimal y = b.value().multiply(a.denominator());
        return switch (op) {
            case "delta" -> new Cell(x.subtract(y), a.denominator().multiply(b.denominator()));
            case "percent" -> new Cell(x.movePointRight(2), y);
            case "growth" -> new Cell(x.subtract(y).movePointRight(2), y);
            case "ratio" -> new Cell(x, y);
            default -> throw unavailable();
        };
    }

    String caption() {
        String a = "第" + (numerator + 1) + "项";
        String b = "第" + (denominator + 1) + "项";
        return switch (op) {
            case "delta" -> "变化量（" + a + " − " + b + "）";
            case "percent" -> "占比（" + a + " ÷ " + b + "，%）";
            case "growth" -> "增长率（(" + a + " − " + b + ") ÷ " + b + "，%）";
            case "ratio" -> "比值（" + a + " ÷ " + b + "）";
            default -> throw unavailable();
        };
    }
}

package com.auraboot.framework.aurabot.service;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** Check explicit constraints in the original question before any aggregate can be executed.
 * Ambiguous or unrepresentable predicates must be clarified, never silently relaxed. */
final class AggregatePlanChecks {
    private AggregatePlanChecks() {}

    private static final Pattern EQUALITY = Pattern.compile(
            "([^，。；、,;？?\\s]{1,120}?)(?:等于|为|=|是)\\s*[「“\"‘']([^」”\"’']{1,160})[」”\"’']");
    private static final Pattern TOP = Pattern.compile(
            "(?i)(?:前|\\btop)\\s*([1-9][0-9]{0,3})(?![0-9])(?:名|位|家|条|个|台|\\b)");
    private static final Pattern THRESHOLD = Pattern.compile(
            "(合计|总额|总和|总金额|总数|平均值?|最大值?|最小值?)(?:金额)?(?:严格)?(超过|大于|高于|低于|小于|至少|不少于|不低于|不超过|至多|>=|<=|>|<)\\s*([0-9]+(?:[.][0-9]+)?)(万|亿)?");


    static boolean unverifiedPredicate(String question, Set<String> available) {
        var conditions = EQUALITY.matcher(question);
        while (conditions.find()) {
            String phrase = conditions.group(1);
            if (available.stream().noneMatch(phrase::endsWith)) return true;
        }
        return false;
    }

    static Map<String, Object> validate(Map<?, ?> plan, String question, List<?> list) {
        var missing = new LinkedHashSet<String>();
        for (Object item : list) {
            if (item instanceof Map<?, ?> metric && !"count".equals(metric.get("op"))
                    && (!(metric.get("field") instanceof String field) || field.isBlank())) {
                missing.add("Each numeric metric requires field. Move the field label out of path into field.");
            }
        }
        var quoted = EQUALITY.matcher(question);
        while (quoted.find()) {
            String phrase = quoted.group(1);
            String value = quoted.group(2);
            if (list.stream().noneMatch(item -> preservesEquality(item, phrase, value))) {
                missing.add("Missing exact named condition. Use the requested field and value only. "
                        + "If the source is unavailable, explain that verification is impossible and stop.");
            }
        }
        var top = TOP.matcher(question);
        if (top.find() && !top.group(1).equals(String.valueOf(plan.get("limit")))) missing.add("limit=" + top.group(1));
        validateSort(plan, question, list, missing);
        validateThreshold(plan, question, list, missing);
        var requestedOps = Map.of("最大值", "max", "最小值", "min", "平均值", "avg", "合计", "sum", "笔数", "count");
        for (var entry : requestedOps.entrySet()) {
            if (question.contains(entry.getKey()) && list.stream().noneMatch(item ->
                    item instanceof Map<?, ?> m && entry.getValue().equals(m.get("op")))) {
                missing.add("metric " + entry.getValue());
            }
        }
        if (missing.isEmpty()) return null;
        return Map.of("success", true, "outcome", "definitions", "missing", List.copyOf(missing),
                "instruction", "No records read. Resubmit aggregate with ALL metrics, filters, having, orderBy, limit "
                        + "as requested. metric is a one-based index. Never discard a condition.");
    }

    private static boolean preservesEquality(Object item, String phrase, String value) {
        if (!(item instanceof Map<?, ?> metric) || !(metric.get("filters") instanceof List<?> filters)) {
            return false;
        }
        for (Object filter : filters) {
            if (filter instanceof Map<?, ?> condition && condition.get("field") instanceof String field
                    && !field.isBlank() && phrase.endsWith(field) && value.equals(condition.get("value"))
                    && "eq".equals(condition.get("op"))) {
                return true;
            }
        }
        return false;
    }

    private static void validateSort(Map<?, ?> plan, String question, List<?> list, Set<String> missing) {
        String direction = question.contains("降序") || question.contains("从高到低") ? "desc"
                : question.contains("升序") || question.contains("从低到高") ? "asc" : null;
        if (direction != null && (!(plan.get("orderBy") instanceof Map<?, ?> order)
                || !direction.equals(order.get("direction")))) missing.add("orderBy.direction=" + direction);
        if (direction != null && plan.get("orderBy") instanceof Map<?, ?> sort
                && sort.get("metric") instanceof Number position) {
            int i = position.intValue() - 1;
            Object op = i >= 0 && i < list.size() && list.get(i) instanceof Map<?, ?> selected
                    ? selected.get("op") : null;
            if (question.matches("(?s).*(合计|总金额|总额)(降序|升序|从高到低|从低到高).*")
                    && !"sum".equals(op)) missing.add("orderBy.metric must refer to sum");
            if (question.matches("(?s).*总数(降序|升序|从高到低|从低到高).*")
                    && !"count".equals(op)) missing.add("orderBy.metric must refer to count");
        }
    }

    private static void validateThreshold(Map<?, ?> plan, String question, List<?> list, Set<String> missing) {
        var threshold = THRESHOLD.matcher(question);
        if (threshold.find()) {
            String op = switch (threshold.group(2)) {
                case "超过", "高于", "大于", ">" -> "gt";
                case "低于", "小于", "<" -> "lt";
                case "不超过", "至多", "<=" -> "le";
                default -> "ge";
            };
            String metric = switch (threshold.group(1)) {
                case "总数" -> "count";
                case "平均", "平均值" -> "avg";
                case "最大", "最大值" -> "max";
                case "最小", "最小值" -> "min";
                default -> "sum";
            };
            var value = new java.math.BigDecimal(threshold.group(3)).movePointRight(
                    threshold.group(4) == null ? 0 : "万".equals(threshold.group(4)) ? 4 : 8);
            if (!(plan.get("having") instanceof Map<?, ?> having) || !op.equals(having.get("op"))
                    || !(having.get("value") instanceof Number n)
                    || value.compareTo(new java.math.BigDecimal(n.toString())) != 0
                    || !(having.get("metric") instanceof Number index) || index.intValue() < 1
                    || index.intValue() > list.size() || !(list.get(index.intValue() - 1) instanceof Map<?, ?> target)
                    || !metric.equals(target.get("op"))) missing.add("having on " + metric + " " + op + " " + value);
        }
    }
}

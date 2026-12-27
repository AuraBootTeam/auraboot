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
        if (question.matches("(?s).*(增长率|同比|环比|占比|比率|转化率|完成率|合格率|复发率).*")
                && (!(plan.get("formulas") instanceof List<?> formulas) || formulas.isEmpty())) {
            missing.add("Include formulas using independently resolved numerator and denominator, or clarify.");
        }
        if (question.matches("(?s).*(同比|环比|本月|上月|本季度|上季度|本周|上周|近[0-9]+天).*")
                && list.stream().noneMatch(item -> item instanceof Map<?, ?> m && m.containsKey("period"))) {
            missing.add("Specify the requested business period and date field or clarify.");
        }
        if ("all".equals(plan.get("groupBy")) && question.matches("(?s).*(每台|每个|每家|每位|每份|逐家|逐台|逐条).*")) {
            missing.add("Do not collapse the requested per-record groups. Use groupBy=each for the current list.");
        }
        if (question.matches("(?s).*(原币种|按币种分别|分币种).*") && !"split".equals(plan.get("currency"))) {
            missing.add("Use currency=split with groupBy=all, no conversion.");
        }
        if (question.matches("(?s).*(折算为|换算为|折算成|换算成).*") && !plan.containsKey("rateDate") && !plan.containsKey("targetUnit")) {
            missing.add("Missing target currency or user-specified rate date. Clarify if unknown.");
        }
        if (plan.containsKey("currency") && list.stream().anyMatch(item ->
                item instanceof Map<?, ?> metric && "count".equals(metric.get("op")))) {
            missing.add("Currency plans use only requested money measures. Do not append a record count.");
        }
        if (question.matches("(?s).*(同比|环比).*") && question.contains("合计")
                && !question.matches("(?s).*(数量|次数|笔数|个数|单数|几笔|多少条).*")
                && list.stream().anyMatch(item -> item instanceof Map<?, ?> m && "count".equals(m.get("op")))) {
            missing.add("Only sum the requested values in the specified order. No extra record count. Update formula indices.");
        }
        if (question.matches("(?s).*(同比|环比).*") && !comparablePeriods(plan, list, question)) {
            missing.add("Growth needs current numerator and prior denominator of the same period unit, field and scope.");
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

    private static boolean comparablePeriods(Map<?, ?> plan, List<?> list, String question) {
        if (!(plan.get("formulas") instanceof List<?> formulas) || formulas.isEmpty()) {
            return false;
        }
        boolean compared = false;
        for (Object item : formulas) {
            if (!(item instanceof Map<?, ?> formula)
                    || !Set.of("growth", "delta").contains(String.valueOf(formula.get("op")))) {
                continue;
            }
            if (!(formula.get("numerator") instanceof Number a) || !(formula.get("denominator") instanceof Number b)
                    || a.intValue() < 1 || b.intValue() < 1 || a.intValue() > list.size() || b.intValue() > list.size()
                    || !(list.get(a.intValue() - 1) instanceof Map<?, ?> left)
                    || !(list.get(b.intValue() - 1) instanceof Map<?, ?> right)
                    || !(left.get("period") instanceof Map<?, ?> current)
                    || !(right.get("period") instanceof Map<?, ?> prior)
                    || !java.util.Objects.equals(left.get("filters"), right.get("filters"))) {
                return false;
            }
            int distance = question.contains("同比") ? switch (String.valueOf(current.get("unit"))) {
                case "year" -> 1;
                case "quarter" -> 4;
                case "month" -> 12;
                default -> 0;
            } : 1;
            var expected = new java.util.HashMap<Object, Object>(current);
            int offset = current.get("offset") instanceof Number n ? n.intValue() : 0;
            expected.put("offset", offset - distance);
            if (distance == 0 || !expected.equals(prior)) {
                return false;
            }
            compared = true;
        }
        return compared;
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

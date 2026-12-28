package com.auraboot.framework.aurabot.service;

import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/** Routing is only a hint. A model cannot authorize widening the scope or dropping a predicate. */
final class MetricTurn {
    private static final Pattern ANALYSIS = Pattern.compile("折算|换算|同比|环比|占比|比率|增长率|转化率|完成率|合格率|复发率|统计|合计|均值|平均值|指标|报表口径|分组|最高值");
    private static final Pattern OTHER = Pattern.compile("导出|下载|创建|新建|修改|删除|审批|提交|发送|图表|仪表盘|工作簿|Excel",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern ORIGINAL = Pattern.compile(
            "(?:请)?(?:查看|读取|显示|按)?《([^《》\\r\\n]{1,128})》(?:的)?(?:原报表指标|原报表口径|发布指标)[。！]?");
    private MetricTurn() {}

    static boolean inspectForCalculation(Map<String, Object> input, String question) {
        return input.size() == 1 && "discover".equals(input.get("metric")) && focused(question)
                && !question.matches("(?s).*(指标|发现|报表|口径|可用|能查).*")
                && question.matches("(?s).*(合计|平均值|最大值|最小值|笔数|增长率).*");
    }

    // Some models echo the discovery hint alongside a calculation or path inspection.
    // Only discard that redundant hint, never a filter, report or clarification.
    static Map<String, Object> normalize(Map<String, Object> input, String question) {
        // Some providers repeat the path they just inspected alongside the final membership query.
        // Only drop an exact duplicate. All predicates still pass coverage and authorization.
        if (input.size() == 2 && input.get("inspect") instanceof List<?> path && !path.isEmpty()
                && input.get("rules") instanceof List<?> rules && SetPlanCoverage.membershipOnly(question)
                && rules.stream().anyMatch(r -> r instanceof Map<?, ?> rule && path.equals(rule.get("path")))) {
            return Map.of("rules", rules);
        }
        if (input.get("follow") instanceof Map<?, ?> edit && follow(question)) {
            if (edit.containsKey("reference")) return Map.of();
            var reference = Pattern.compile("第([1-9][0-9]{0,5})次分析").matcher(question);
            if (reference.find()) {
                var selected = new java.util.LinkedHashMap<Object,Object>(edit);
                selected.put("reference", reference.group(1));
                if (reference.find()) return Map.of();
                return Map.of("follow",selected);
            }
            var drill = Pattern.compile("下钻(?:到|至)?[「“]([^」”]{1,100})[」”]").matcher(question);
            if (drill.find() && edit.size() == 1 && "history".equals(edit.get("op"))) {
                return Map.of("follow", Map.of("op", "drill", "group", drill.group(1)));
            }
        }
        if (input.size()==2 && input.get("aggregate") instanceof Map<?, ?> group
                && input.get("groupBy") instanceof String label && label.equals(group.get("groupBy"))) {
            input=Map.of("aggregate",group);
        }
        if (input.get("aggregate") instanceof Map<?, ?> raw && question != null
                && java.util.Set.of("aggregate", "currency", "rateDate", "targetUnit").containsAll(input.keySet())) {
            var plan = new java.util.LinkedHashMap<Object, Object>(raw);
            if (plan.containsKey("sourceCurrency")) return Map.of("metric", "unavailable");
            if (plan.get("filters") instanceof List<?> common && plan.get("metrics") instanceof List<?> metrics
                    && !metrics.isEmpty() && metrics.getFirst() instanceof Map<?, ?> first
                    && first.get("path") instanceof List<?> path && metrics.stream().allMatch(item ->
                    item instanceof Map<?, ?> m && path.equals(m.get("path")) && !m.containsKey("filters"))) {
                var bound = new java.util.ArrayList<>();
                for (var item : metrics) {
                    var measure = new java.util.LinkedHashMap<Object, Object>((Map<?, ?>) item);
                    measure.put("filters", common);
                    bound.add(measure);
                }
                plan.remove("filters");
                plan.put("metrics", bound);
            }
            for (String key : List.of("currency", "rateDate", "targetUnit")) {
                if (input.containsKey(key)) {
                    if (plan.containsKey(key)) return input;
                    plan.put(key, input.get(key));
                }
            }
            var conversion = Pattern.compile("(?:换算|折算)(?:为|成)(小时|分钟|秒|千克|克|吨|千米|米|毫米|厘米)(?:[，。、 ]|$)").matcher(question);
            if (conversion.find()) {
                String unit = conversion.group(1);
                var aliases = Map.of("小时", "h hour hours", "分钟", "min minute minutes", "秒", "s second seconds",
                        "克", "g gram grams", "千克", "kg kilogram kilograms", "吨", "t tonne tonnes",
                        "毫米", "mm millimeter millimeters", "厘米", "cm centimeter centimeters",
                        "米", "m meter meters", "千米", "km kilometer kilometers");
                var accepted = List.of((unit + " " + aliases.get(unit)).split(" "));
                if (conversion.find() || plan.containsKey("targetUnit") && !accepted.contains(plan.get("targetUnit")))
                    return Map.of("metric", "unavailable");
                // A per-measure conversion is equivalent only when there is a single measure.
                if (plan.get("metrics") instanceof List<?> measures && measures.size() == 1
                        && measures.getFirst() instanceof Map<?, ?> item && item.containsKey("targetUnit")) {
                    var copy = new java.util.LinkedHashMap<Object, Object>(item);
                    if (!accepted.contains(copy.remove("targetUnit"))) return Map.of("metric", "unavailable");
                    plan.put("metrics", List.of(copy));
                }
                plan.put("targetUnit", unit);
            } else if (plan.containsKey("targetUnit")) {
                return Map.of("metric", "unavailable");
            }
            var currency = Pattern.compile("(?:只统计|仅统计|只计算|仅计算)(人民币|美元|欧元|英镑|日元|港币|[A-Z]{3})(?:[，。、 ]|$)").matcher(question);
            if (currency.find() && !question.matches("(?s).*(折算|换算|原币种).*")) {
                String label = currency.group(1);
                String code = switch (label) {
                    case "人民币" -> "CNY";
                    case "美元" -> "USD";
                    case "欧元" -> "EUR";
                    case "英镑" -> "GBP";
                    case "日元" -> "JPY";
                    case "港币" -> "HKD";
                    default -> label;
                };
                if (code.equals(plan.get("currency")) || label.equals(plan.get("currency"))) plan.remove("currency");
                plan.put("sourceCurrency", code);
            }
            // Some providers echo the preview ceiling as an unordered top-N.
            if ("50".equals(String.valueOf(plan.get("limit")))
                    && !question.matches("(?is).*(前\\s*[0-9]|top|排名|排序|最多|最高|最低).*")) plan.remove("limit");
            return Map.of("aggregate", plan);
        }
        // An unverified KPI can still be clarified with the current user's authorized choices.
        // A clarification can carry a redundant inspection hint. Do not execute that path.
        boolean clarificationWithPath = input.size() == 2 && "clarify".equals(input.get("metric"))
                && input.get("inspect") instanceof List<?>;
        if ((clarificationWithPath || (input.size() == 1 && "unavailable".equals(input.get("metric"))))
                && focused(question) && question.contains("指标")
                && !question.matches("(?s).*[《「“].*")) {
            return Map.of("metric", "clarify");
        }
        if (input.size() == 2 && "discover".equals(input.get("metric"))
                && focused(question) && !question.matches("(?s).*(发现|指标|报表|口径|《).*")) {
            if (input.get("inspect") instanceof List<?> path) {
                return Map.of("inspect", path);
            }
            if (input.get("aggregate") instanceof Map<?, ?> plan) {
                return Map.of("aggregate", plan);
            }
        }
        return input;
    }

    static boolean follow(String question) {
        return question != null && !OTHER.matcher(question).find()
                && question.matches("(?s).*(第[1-9][0-9]{0,5}次分析|刚才的结果|上次结果|上一份结果|上一步|撤销上次|在此基础上|继续按|下钻|回到上次|重新核算|上个结果|沿用刚才).*");
    }

    static boolean focused(String question) {
        return question != null && ANALYSIS.matcher(question).find() && !OTHER.matcher(question).find()
                && !SetPlanCoverage.membershipOnly(question);
    }

    // Do not turn an undefined business term into a plausible but unrequested raw measure.
    static boolean needsClarification(Map<?, ?> plan, String question) {
        if (!focused(question) || !(plan.get("metrics") instanceof List<?> metrics)) {
            return false;
        }
        for (var item : metrics) {
            if (item instanceof Map<?, ?> metric && !"count".equals(metric.get("op"))
                    && metric.get("field") instanceof String field && !field.isBlank() && !question.contains(field)) {
                return true;
            }
        }
        return false;
    }

    static boolean allowed(Map<String, Object> input, String question) {
        if (question == null) {
            return !input.containsKey("report")
                    && !(input.get("aggregate") instanceof Map<?, ?> plan && plan.containsKey("missing"));
        }
        if (input.get("follow") instanceof Map<?, ?> follow) {
            String op = String.valueOf(follow.get("op"));
            if (question.contains("下钻")) return "drill".equals(op) && follow.get("group") instanceof String label
                    && !label.isBlank() && question.contains(label);
            if (question.matches("(?s).*(上一步|撤销上次).*")) return "undo".equals(op);
            if (question.contains("重新核算")) return "refresh".equals(op);
            if (question.contains("历史结果")) return "history".equals(op);
            if (follow.get("aggregate") instanceof Map<?, ?> aggregate)
                return !aggregate.containsKey("sourceCurrency") && allowed(Map.of("aggregate", aggregate), question);
        }
        if (input.containsKey("report")) {
            var match = ORIGINAL.matcher(question.strip());
            return match.matches() && match.group(1).equals(input.get("report"));
        }
        if (question.contains("《") && !input.containsKey("metric")) {
            return false;
        }
        if (input.get("aggregate") instanceof Map<?, ?> aggregate && aggregate.containsKey("currency")
                && !"split".equals(aggregate.get("currency"))
                && (!(aggregate.get("currency") instanceof String target) || !question.contains(target)
                || !(aggregate.get("rateDate") instanceof String date) || !question.contains(date)
                || !question.matches("(?s).*(换算|折算).*"))) {
            return false;
        }
        if (!(input.get("aggregate") instanceof Map<?, ?> plan) || !plan.containsKey("missing")) {
            return true;
        }
        if (!(plan.get("missing") instanceof List<?> missing)) {
            return false;
        }
        if (missing.isEmpty()) {
            return true;
        }
        // Partial delivery is opt-in and confined to separate columns on a complete, unfiltered grouping.
        return missing.size() <= 4 && question.matches("(?s).*(分别|独立|能算|可核实|可计算).*")
                && !question.matches("(?s).*(排名|最高|最低|排序|超过|大于|小于|筛选|仅限|只看|降序|升序|前\\s*\\d+).*")
                && missing.stream().allMatch(v -> v instanceof String s
                        && s.matches("[\\p{L}\\p{N}]{2,32}") && question.contains(s))
                && !plan.containsKey("limit") && !plan.containsKey("having") && !plan.containsKey("orderBy")
                && plan.get("metrics") instanceof List<?> metrics && metrics.stream().allMatch(m ->
                    m instanceof Map<?, ?> spec
                            && (!spec.containsKey("filters") || List.of().equals(spec.get("filters"))));
    }
}

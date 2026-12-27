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

    // Some models echo the discovery hint alongside a calculation or path inspection.
    // Only discard that redundant hint, never a filter, report or clarification.
    static Map<String, Object> normalize(Map<String, Object> input, String question) {
        // An unverified KPI can still be clarified with the current user's authorized choices.
        if (input.size() == 1 && "unavailable".equals(input.get("metric"))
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

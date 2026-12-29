package com.auraboot.framework.aurabot.service;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class SetPlanCoverageTest {
    @Test void dateRangeMustComeFromTheUser() {
        assertEquals(14, SetPlanCoverage.horizon("未来两周会不会缺料？"));
        assertEquals(14, SetPlanCoverage.horizon("接下来 14 天有哪些订单有交付风险？"));
        assertEquals(0, SetPlanCoverage.horizon("接下来 95 天库存风险"));
        assertEquals(0, SetPlanCoverage.horizon("未来一周和未来两周缺货"));
        assertEquals(0, SetPlanCoverage.horizon("未来两周订单销售额"));
        assertEquals(0, SetPlanCoverage.horizon(null));
    }

    @Test void overviewProvidesVerifiedChildrenWithoutExposingARead() {
        var turn = new SetPlanCoverage();
        String question = "帮我盯住当前列表，哪些已经逾期了？";
        turn.observe(Map.of("inspect", List.of()), Map.of("outcome", "definitions", "next", List.of("催款任务"),
                "children", Map.of("催款任务", Map.of("标题", "string"))), question);
        assertNull(turn.deadlineCorrection(Map.of("due", "期限", "quantity", "应收", "completed", "实收",
                "active", "待结清", "state", "单据状态", "action", "催款任务"), question));
    }

    @Test void missingObligationActionMustBeCorrectedBeforeEvaluation() {
        var turn = new SetPlanCoverage();
        var question = "持续关注逾期，关联提醒任务";
        String edge = "提醒任务（来源）";
        turn.observe(Map.of("inspect", List.of()),
                Map.of("outcome","definitions","next",List.of(edge)), question);
        var input = new java.util.HashMap<>(Map.of("due","日期","quantity","数量",
                "completed","完成量","state","状态","active","有效"));
        assertNotNull(turn.deadlineCorrection(input,question));
        input.put("action",edge);
        assertNotNull(turn.deadlineCorrection(input,question));
        turn.observe(Map.of("inspect",List.of(edge)),
                Map.of("outcome","definitions","fields",Map.of()),question);
        assertNull(turn.deadlineCorrection(input,question));
        assertNotNull(turn.deadlineCorrection(input,question+"，包含延期判断"));
        assertNotNull(turn.deadlineCorrection(input,question+"，按金额降序"));
    }

    @Test void resolvesOnlyExplicitVisibleChildFields() {
        var turn = new SetPlanCoverage();
        var key = "签收（订单）";
        var input = Map.of("completed", key + ".数量");
        assertSame(input, turn.normalizeDeadline(input));
        turn.observe(Map.of("inspect", List.of()), Map.of("outcome", "definitions", "next", List.of(key),
                "children", Map.of(key, Map.of("数量", "integer"))), "帮我盯住逾期");
        assertEquals(Map.of("settlement", key, "completed", "数量"), turn.normalizeDeadline(input));
        var unknown = Map.of("completed", key + ".隐藏量");
        assertSame(unknown, turn.normalizeDeadline(unknown));
        var conflict = Map.of("completed", key + ".数量", "settlement", "其他");
        assertSame(conflict, turn.normalizeDeadline(conflict));
    }

    @Test void qualifiedAmountMustNotBeGuessed() {
        var turn = new SetPlanCoverage();
        String question = "持续关注逾期";
        turn.observe(Map.of("inspect", List.of()), Map.of("outcome", "definitions", "next", List.of()), question);
        for (var child : List.of("明细", "任务")) {
            turn.observe(Map.of("inspect", List.of(child)), Map.of("outcome", "definitions", "fields", Map.of()), question);
        }
        var plan = new java.util.HashMap<>(Map.of("due", "日期", "state", "状态", "active", "有效",
                "quantity", "总量", "completed", "明细.数量", "settlement", "明细", "action", "任务"));
        assertNotNull(turn.deadlineCorrection(plan, question));
        plan.put("completed", "数量");
        assertNull(turn.deadlineCorrection(plan, question));
    }

    @Test void terminalTimelineCoversOnlyItsVerifiedObject() {
        var turn = new SetPlanCoverage();
        String question = "哪些客户最近动态没有活动？";
        turn.observe(Map.of("inspect", List.of()),
                Map.of("outcome", "definitions", "timelines", List.of("最近动态")), question);
        turn.observe(Map.of("inspect", List.of("最近动态", "活动")),
                Map.of("outcome", "definitions"), question);
        var rules = List.of(Map.of("path", List.of("最近动态")));
        assertNotNull(turn.correction(rules));
        turn.observe(Map.of("inspect", List.of("最近动态")),
                Map.of("outcome", "definitions", "level", 1, "object", "活动", "next", List.of()), question);
        assertNull(turn.correction(rules));
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("其他动态")))));
        turn.observe(Map.of("inspect", List.of("最近动态", "活动明细")),
                Map.of("outcome", "definitions"), "检查活动明细");
        assertNotNull(turn.correction(rules));
    }

    @Test void timelinesAreAlternativeTerminalPaths() {
        var turn = new SetPlanCoverage();
        turn.observe(Map.of("inspect", List.of()),
                Map.of("outcome", "definitions", "timelines", List.of("动态", "活动")), "动态");
        var correction = turn.correction(List.of(Map.of("path", List.of("动态", "活动"))));
        assertEquals(List.of("动态"), correction.get("terminalPath"));
        assertNull(turn.correction(List.of(Map.of("path", List.of("动态")))));
    }

    @Test void directTimelineInspectionAlsoIdentifiesTerminalPaths() {
        var turn = new SetPlanCoverage();
        turn.observe(Map.of("inspect", List.of("动态")),
                Map.of("outcome", "definitions", "level", 1, "terminalTimeline", true,
                        "object", "活动", "next", List.of()), "动态中的活动");
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("动态", "活动")))));
        assertNull(turn.correction(List.of(Map.of("path", List.of("动态")))));
    }

    @Test void truncatedPathIsAPlanErrorNotEvidenceOfMissingData() {
        var turn = new SetPlanCoverage();
        var filters = List.of(Map.of("level", 3, "field", "Name", "value", "Item"));
        var issue = turn.correction(List.of(Map.of("path", List.of("A"), "filters", filters)));
        assertEquals(1, issue.get("pathLength"));
        assertEquals(3, issue.get("requiredLevel"));
        assertFalse(issue.containsKey("missingObjects"));
        assertNull(turn.correction(List.of(Map.of("path", List.of("A", "B", "C"), "filters", filters))));
    }

    @Test void anchoredDetailsCannotBeReplacedByAnUnscopedList() {
        var turn = new SetPlanCoverage();
        turn.relatedRead();
        assertTrue(turn.allows("platform_related_records"));
        assertFalse(turn.allows("list_quotes"));
        assertTrue(new SetPlanCoverage().allows("list_quotes"));
    }

    @Test void separateSingleRecordConditionsFromGroupedThresholds() {
        var turn = new SetPlanCoverage();
        assertNotNull(turn.aggregateCorrection(Map.of(), "哪些客户有单笔金额大于20万的订单且没有跟进？"));
        assertTrue(SetPlanCoverage.membershipOnly("仅在勾选的客户中筛选存在商机的客户。"));
        assertFalse(SetPlanCoverage.membershipOnly("筛选存在商机的客户，统计商机总数。"));
        assertTrue(SetPlanCoverage.membershipOnly("请筛选当前范围内没有任何可见记录的项目。"));
        assertFalse(SetPlanCoverage.membershipOnly("请筛选没有记录的项目，统计总数。"));
        assertFalse(SetPlanCoverage.membershipOnly("哪些客户订单金额合计超过20万？"));
        assertFalse(SetPlanCoverage.membershipOnly("Which accounts have the highest total?"));
    }

    @Test void exclusionsCannotBeDroppedBetweenDiscoveryAndExecution() {
        var turn = new SetPlanCoverage();
        assertTrue(turn.allows("list_assets"));
        turn.observe(Map.of("inspect", List.of("History")), Map.of("outcome", "definitions", "level", 1,
                "fields", Map.of("type", List.of("Call", "Visit"))), "No Call or Visit");
        assertFalse(turn.allows("list_assets"));
        assertTrue(turn.allows("platform_filter_set"));
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("Orders")))));
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("History"), "filters", List.of(Map.of("value", "Call"))))));
        assertNull(turn.correction(List.of(Map.of("path", List.of("History"), "filters", List.of(Map.of("value", "Call,Visit"))))));
    }

    @Test void unavailableNamedTargetCannotBeReplacedWithAnIntermediateField() {
        var turn = new SetPlanCoverage();
        turn.observe(Map.of("inspect", List.of("Jobs", "Lines", "Parts（Reference）")),
                Map.of("outcome", "definitions"), "Select equipment by Parts name");
        assertNotNull(turn.correction(List.of(Map.of("path", List.of("Jobs", "Lines")))));
        assertNull(turn.correction(List.of(Map.of("path", List.of("Jobs", "Lines", "Parts（Reference）")))));
    }

    @Test void requireHavingSortAndTopBeforeComputing() {
        var coverage = new SetPlanCoverage();
        var plan = new java.util.HashMap<String, Object>();
        String question = "按合计超过50万筛选，降序取前2名";
        plan.put("metrics", List.of(Map.of("op", "count"), Map.of("op", "sum", "field", "金额")));
        assertNotNull(coverage.aggregateCorrection(plan, question));
        plan.put("limit", 2);
        plan.put("orderBy", Map.of("metric", 2, "direction", "desc"));
        plan.put("having", Map.of("metric", 1, "op", "gt", "value", 500000));
        assertNotNull(coverage.aggregateCorrection(plan, question));
        plan.put("having", Map.of("metric", 2, "op", "gt", "value", 500000));
        assertNull(coverage.aggregateCorrection(plan, question));
    }

    @Test void quotedConditionCannotDisappearOrMoveToASimilarField() {
        var coverage = new SetPlanCoverage();
        String question = "按项目统计物料名称为「配件」的数量合计";
        var metric = new java.util.HashMap<String, Object>();
        metric.put("op", "sum");
        metric.put("field", "数量");
        var plan = Map.of("metrics", List.of(metric));
        assertNotNull(coverage.aggregateCorrection(plan, question));
        metric.put("filters", List.of(Map.of("op", "eq", "field", "明细名称", "value", "配件")));
        assertNotNull(coverage.aggregateCorrection(plan, question));
        metric.put("filters", List.of(Map.of("op", "eq", "field", "物料名称", "value", "配件")));
        assertNull(coverage.aggregateCorrection(plan, question));
    }
}

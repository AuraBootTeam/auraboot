package com.auraboot.framework.aurabot.service;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class MetricTurnTest {
    @Test void onlyDropRootInspectionWhenARequestedRuleTargetsTheRoot() {
        var root = List.of(Map.of("path", List.of(), "match", "any"));
        var request = Map.<String,Object>of("inspect", List.of(), "rules", root);
        assertEquals(Map.of("rules",root), MetricTurn.normalize(request,"哪些工单已修复？"));
        var other = Map.<String,Object>of("inspect", List.of(), "rules", List.of(Map.of("path", List.of("设备"))));
        assertSame(other, MetricTurn.normalize(other,"哪些工单已修复？"));
    }

    @Test void onlyDropAnExactInspectionEchoOnMembershipQueries() {
        var branch = List.of("商机（关联客户）");
        var rules = List.of(
                Map.of("path", branch, "match", "any", "filters", List.of(
                        Map.of("level", 1, "field", "预期金额", "op", "gt", "value", "200000"))),
                Map.of("path", List.of("最近动态"), "match", "none", "filters", List.of(
                        Map.of("level", 1, "field", "活动日期", "op", "days", "value", "30"))));
        var both = Map.<String,Object>of("inspect", branch, "rules", rules);
        var question = "哪些客户有商机且没有近期跟进？";
        assertSame(rules, MetricTurn.normalize(both, question).get("rules"));
        assertEquals(1, MetricTurn.normalize(both, question).size());
        assertSame(both, MetricTurn.normalize(both, "统计哪些客户的商机总额"));
        var other = Map.<String,Object>of("inspect", List.of("商机"), "rules", rules);
        assertSame(other, MetricTurn.normalize(other, question));
        var mixed = Map.<String,Object>of("inspect", branch, "rules", rules, "metric", "discover");
        assertSame(mixed, MetricTurn.normalize(mixed, question));
    }

    @Test void clarifyAnUndefinedMetricWithoutExecutingAnExtraInspection() {
        var request = Map.<String, Object>of("metric", "clarify", "inspect", List.of("商机"));
        assertEquals(Map.of("metric", "clarify"), MetricTurn.normalize(request, "请统计销售额这个业务指标。"));
        assertSame(request, MetricTurn.normalize(request, "查看《商机》原报表指标"));
        var mixed = Map.<String, Object>of("metric", "clarify", "rules", List.of());
        assertSame(mixed, MetricTurn.normalize(mixed, "请统计销售额这个业务指标。"));
    }

    @Test void onlyRedirectStandaloneDiscoveryForAnExplicitCalculation() {
        var discovery = Map.<String, Object>of("metric", "discover");
        assertTrue(MetricTurn.inspectForCalculation(discovery, "统计每个部门的报销金额合计"));
        assertFalse(MetricTurn.inspectForCalculation(discovery, "能查哪些报销金额合计指标"));
        assertFalse(MetricTurn.inspectForCalculation(Map.of("metric", "clarify"), "统计报销合计"));
        assertFalse(MetricTurn.inspectForCalculation(Map.of("metric", "discover", "rules", List.of()), "统计报销合计"));
    }

    @Test void unverifiedKpiOffersClarificationWithoutSubstitutingForAnExplicitReport() {
        var input = Map.<String, Object>of("metric", "unavailable");
        assertEquals(Map.of("metric", "clarify"), MetricTurn.normalize(input, "请统计缺陷率指标"));
        assertSame(input, MetricTurn.normalize(input, "查看《质量》原报表指标"));
        assertSame(input, MetricTurn.normalize(input, "统计名称为「甲」的记录"));
    }

    @Test void onlyRedundantDiscoveryCanBeIgnoredForCalculations() {
        var plan = Map.of("groupBy", "each");
        var input = Map.<String, Object>of("metric", "discover", "aggregate", plan);
        assertEquals(Map.of("aggregate", plan), MetricTurn.normalize(input, "各产品销量合计"));
        assertSame(input, MetricTurn.normalize(input, "有哪些销售统计指标"));
        var lookup = Map.<String, Object>of("metric", "discover", "inspect", List.of("Items"));
        assertEquals(Map.of("inspect", List.of("Items")), MetricTurn.normalize(lookup, "各产品销量合计"));
        var extra = Map.<String, Object>of("metric", "discover", "aggregate", plan, "inspect", List.of());
        assertSame(extra, MetricTurn.normalize(extra, "各产品销量合计"));
        var mixed = Map.<String, Object>of("metric", "clarify", "aggregate", plan);
        assertSame(mixed, MetricTurn.normalize(mixed, "各产品销量合计"));
    }

    @Test void exactTitleDoesNotAuthorizeDroppingAdditionalConditions() {
        var report = Map.<String, Object>of("report", "季度核对");
        assertTrue(MetricTurn.allowed(report, "查看《季度核对》原报表指标"));
        assertFalse(MetricTurn.allowed(report, "查看《季度核对》原报表指标，只要一区"));
        assertFalse(MetricTurn.allowed(report, "查看《其他》原报表指标"));
        assertFalse(MetricTurn.allowed(Map.of("aggregate", Map.of()), "查看《季度核对》原报表指标"));
        assertFalse(MetricTurn.allowed(report, null));
    }

    @Test void neverPartiallyRankOrChangePopulation() {
        var metric = Map.of("op", "count", "path", List.of());
        var partial = Map.<String, Object>of("aggregate", Map.of("metrics", List.of(metric), "missing", List.of("成本")));
        assertTrue(MetricTurn.allowed(partial, "分别统计数量和成本"));
        assertFalse(MetricTurn.allowed(partial, "分别统计成本最高的几家"));
        assertFalse(MetricTurn.allowed(partial, "统计数量和成本"));
        assertFalse(MetricTurn.allowed(partial, "分别统计人数和费用"));
        assertFalse(MetricTurn.allowed(Map.of("aggregate", Map.of("metrics", List.of(metric),
                "missing", List.of("成本"), "limit", 5)), "分别统计数量和成本"));
    }

    @Test void requireVerifiedSourceAndSeparateNumericFields() {
        assertTrue(AggregatePlanChecks.unverifiedPredicate("按物料名称为「零件」统计", java.util.Set.of("明细名称")));
        assertFalse(AggregatePlanChecks.unverifiedPredicate("按物料名称为「零件」统计", java.util.Set.of("物料名称")));
        assertNotNull(AggregatePlanChecks.validate(Map.of(), "平均值",
                List.of(Map.of("op", "avg", "path", List.of("记录", "分数")))));
        assertTrue(MetricTurn.focused("有哪些指标？"));
    }

    @Test void requireExplicitRawMeasureBeforeReplacingABusinessTerm() {
        var plan = Map.of("metrics", List.of(Map.of("op", "sum", "field", "合同金额")));
        assertTrue(MetricTurn.needsClarification(plan, "统计收入"));
        assertFalse(MetricTurn.needsClarification(plan, "统计合同金额合计"));
    }

    @Test void leaveActionsAndMembershipAlone() {
        assertFalse(MetricTurn.focused("导出完整统计报表"));
        assertFalse(MetricTurn.focused("哪些客户有未关闭商机"));
        assertTrue(MetricTurn.focused("分别统计每个客户的订单合计"));
    }

    @Test void conversionKeepsTheRequestedDimensionAndRejectsConflictingUnits() {
        for (String unit : List.of("minute", "min", "分钟", "kg")) {
            var input = Map.<String, Object>of("aggregate", Map.of("metrics",
                    List.of(Map.of("op", "sum", "targetUnit", unit))));
            var expected = Map.of("aggregate", Map.of("metrics", List.of(Map.of("op", "sum")), "targetUnit", "分钟"));
            assertEquals(unit.equals("kg") ? Map.of("metric", "unavailable") : expected,
                    MetricTurn.normalize(input, "维修时长合计，换算为分钟。"));
        }
    }
}

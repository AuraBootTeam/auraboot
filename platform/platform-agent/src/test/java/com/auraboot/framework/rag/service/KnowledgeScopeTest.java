package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeScopeTest {
    private RetrievalResult row(String text) {
        return RetrievalResult.builder().content(text).build();
    }

    @Test
    void matchesWholeCodeIncludingSuffixAndRejectsMissingEvidence() {
        var scope = new KnowledgeScope("R-0603-10K-A 替代料代码？");
        var exact = row("物料 R-0603-10K-A 的核准替代料为 RX19。");
        var hits = scope.filter(List.of(row("物料 R-0603-10K 的核准替代料为 RX17。"),
                row("R-0603-10K-A-2"), exact));
        assertThat(hits).containsExactly(exact);
        assertThat(scope.sourceExcerpt(hits)).contains("RX19").doesNotContain("RX17");
        assertThat(new KnowledgeScope("R-0603-1K").filter(hits)).isEmpty();
        assertThat(new KnowledgeScope("r-0603-10k-a").filter(hits)).containsExactly(exact);
        assertThat(scope.sourceExcerpt(List.of(exact, row("R-0603-10K-A 替代料为 OTHER"))))
                .contains("暂未找到").doesNotContain("RX19", "OTHER");
    }

    @Test
    void excludesWithdrawnWrongPlantModelAndCondition() {
        var current = row("苏州厂 RF-220 作业卡 V3 现行版。产品 AX7 峰值温度 243℃");
        var scope = new KnowledgeScope("按苏州厂最新规定，AX7 在 RF-220 上炉温是多少？");
        assertThat(scope.filter(List.of(
                row("苏州厂 RF-220 AX7 V2 已作废"), row("深圳厂 RF-220 AX7"),
                row("苏州厂 RF-220B AX7"), row("苏州厂 RF-220 AX8"), current))).containsExactly(current);
        assertThat(new KnowledgeScope("SP42 开封前保质期").filter(List.of(row("SP42 开封后可用6小时")))).isEmpty();
        assertThat(new KnowledgeScope("厂区 RF-220 V2").matchesDocument(current.getContent())).isFalse();
    }

    @Test
    void scopeIsRepeatedAcrossChunksAndExplicitRevisionIsRequiredWhenRequested() {
        String scope = "@scope factory=东厂;product=PX6;equipment=M-30;revision=V7;status=active";
        var chunks = new ChunkingService().chunk(scope + "\n" + "assembly ".repeat(100), 160, 10);
        assertThat(chunks).hasSizeGreaterThan(1).allSatisfy(chunk -> {
            assertThat(chunk.content()).startsWith(scope);
            assertThat(new KnowledgeScope("东厂 PX6 M-30 V7").matchesDocument(chunk.content())).isTrue();
            assertThat(new KnowledgeScope("东厂 PX6 M-30 V8").matchesDocument(chunk.content())).isFalse();
            assertThat(new KnowledgeScope("东厂 PX6").matchesDocument(chunk.content())).isFalse();
            assertThat(new KnowledgeScope("西厂 PX6 M-30").matchesDocument(chunk.content())).isFalse();
            assertThat(new KnowledgeScope("东厂 PX6 M-30").matchesDocument(
                    chunk.content().replace("active", "draft"))).isFalse();
        });
    }

    @Test
    void comparisonKeepsBothMachinesButNeverAnotherAlarm() {
        var scope = new KnowledgeScope("SMT-07 和 SMT-08 的 E104 分别先查什么？");
        var first = row("SMT-07 E104 首查真空过滤器");
        var second = row("SMT-08 E104 首查进气阀");
        var selected = scope.filter(List.of(row("SMT-07 E140 首查锁扣"), first, second));
        assertThat(selected).containsExactly(first, second);
        assertThat(scope.sourceExcerpt(selected)).contains("SMT-07 E104 首查真空过滤器", "SMT-08 E104 首查进气阀");
        assertThat(scope.filter(List.of(first))).isEmpty();
    }

    @Test
    void preservesLinkedEvidenceWithoutUnrelatedRecords() {
        var scope = new KnowledgeScope("批次 B90 的最终客户");
        var batch = row("B90 工单 PO-53");
        var shipping = row("PO-53 客户 X");
        assertThat(scope.filter(List.of(batch, row("PO-530 客户 Y"), shipping)))
                .containsExactly(batch, shipping);
    }

    @Test
    void rejectsUnconfirmedProcessSettingsAndMissingPrice() {
        var query = new KnowledgeScope("MX7 当前峰值温度");
        assertThat(query.filter(List.of(row("MX7 峰值温度 200"), row("MX7 草稿 现行版"),
                row("@scope product=MX7\n峰值温度 200"),
                row("@scope product=MX7;status=active;status=active\n峰值温度 200")))).isEmpty();
        assertThat(query.matchesDocument("@scope product=MX7;status=active\n峰值温度 200")).isTrue();
        assertThat(new KnowledgeScope("AP90 油滤采购单价").matchesDocument("AP90 每运行1200小时更换油滤")).isFalse();
    }

    @Test
    void requiresMultipleAnchorsAndUniqueEvidenceForColloquialExcerpts() {
        var scope = new KnowledgeScope("未验的货能算入可用数吗");
        assertThat(scope.searchText("未验")).contains("待检库存", "可用库存");
        var rule = row("待检库存不得转为可用库存。");
        assertThat(scope.supported("仅可用库存")).isFalse();
        assertThat(scope.supported(rule.getContent())).isTrue();
        assertThat(scope.sourceExcerpt(List.of(row("可用库存"), rule))).contains("不得转为");
        assertThat(scope.sourceExcerpt(List.of(rule, row("待检库存可以转为可用库存")))).contains("暂未找到");
        assertThat(new KnowledgeScope("客户资料").searchText("客户资料")).isEqualTo("客户资料");
    }

    @Test
    void resolvesOneWorkOrderOnlyWithinTheSameRelease() {
        var scope = new KnowledgeScope("BT77 最终客户");
        var origin = row("批次 BT77 工单 JT23");
        var target = row("工单 JT23 发给客户 阿甲");
        var other = row("工单 JT23 发给客户 阿乙");
        other.setKbPid("foreign");
        assertThat(scope.sourceExcerpt(List.of(target, other, origin))).contains("阿甲", "BT77").doesNotContain("阿乙");
        other.setKbPid(null);
        other.setIndexReleasePid("previous");
        assertThat(scope.filter(List.of(origin, other))).containsExactly(origin);
        other.setIndexReleasePid(null);
        assertThat(scope.sourceExcerpt(List.of(origin, target, other))).contains("暂未找到");
        assertThat(scope.sourceExcerpt(List.of(origin, row("工单 JT23 计划发给客户 阿乙")))).contains("暂未找到");
        assertThat(scope.sourceExcerpt(List.of(origin, row("工单 JT230 发给客户 阿乙")))).contains("暂未找到");
        assertThat(scope.sourceExcerpt(List.of(origin, row("工单 JT23 发给客户 阿乙 已作废")))).contains("暂未找到");
    }

    @Test
    void recognizesEquipmentNumbersWithoutCrossingMachineBoundaries() {
        var scope = new KnowledgeScope("三号贴片机吸力不足先查什么");
        var expected = row("贴片机 SMT-03 负压不足 首查管路");
        assertThat(scope.filter(List.of(expected, row("贴片机 SMT-30 负压不足 首查接头"),
                row("贴片机 SMT-03-A 负压不足 首查开关")))).containsExactly(expected);
    }

    @Test
    void subjectOverlapDoesNotSupplyAnAbsentAttribute() {
        var request = new KnowledgeScope("CN48 的机床制造商？");
        assertThat(request.sourceExcerpt(List.of(row("机床 CN48 每两周保养一次")))).isNull();
        var lookup = new KnowledgeScope("CN48 对应哪个夹具");
        assertThat(lookup.sourceExcerpt(List.of(row("工装表｜部件｜夹具｜直径；CN48｜G68｜3毫米"))))
                .contains("G68");
    }
}

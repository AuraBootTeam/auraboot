package com.auraboot.framework.aurabot.service;

import org.junit.jupiter.api.Test;
import java.util.List;
import static org.assertj.core.api.Assertions.assertThat;
import static com.auraboot.framework.aurabot.service.KnowledgeFactGuard.*;

class KnowledgeFactGuardTest {
    @Test void onlyPreservesAnExactUnqualifiedModelClaim() {
        String q="YY81 的功率是多少？";
        String direct="匹配到以下原文，请核对适用条件。\n\n`YY81 · PDF p.2 · 功率 42W`";
        var evidence=List.of("# Specification: YY81\tPDF p.2\n功率\t42W");
        assertThat(preferModel(q,"YY81 的功率为 42W。",direct,evidence)).isTrue();
        for (String wrong:List.of("YY81的功率为42mW","YY82的功率为42W","YY81的功率为≤42W","YY81的功率为42W。可以过载"))
            assertThat(preferModel(q,wrong,direct,evidence)).isFalse();
        assertThat(preferModel(q,"YY81的功率为42W",direct.replace("42W","42W 仅低温"),evidence)).isFalse();
    }

    @Test
    void rejectsSignedDecimalChangesExtraClaimsAndImplicitConversions() {
        var sources = List.of("冷藏温度为-4.5℃。", "间隔为十分钟。");
        assertThat(check("温度", "温度为4.5℃", sources)).isEqualTo(Verdict.UNSUPPORTED_MEASURE);
        assertThat(check("时间", "间隔为十分钟，也就是2小时", sources)).isEqualTo(Verdict.UNSUPPORTED_MEASURE);
        assertThat(check("间隔", "间隔为十秒", sources)).isEqualTo(Verdict.UNSUPPORTED_MEASURE);
        assertThat(check("温度", sources.getFirst(), sources)).isEqualTo(Verdict.EXACT_SOURCE);
        assertThat(unitMismatch("需要几箱？", "每盘八件")).isTrue();
        assertThat(unitMismatch("多少分钟？", "十分钟")).isFalse();
    }

    @Test
    void preservesConditionsAndRejectsCrossRecordValueSwaps() {
        assertThat(check("可否使用", "允许使用", List.of("禁止使用"))).isEqualTo(Verdict.POLARITY_CHANGE);
        assertThat(verify("领用条件", "允许领用", List.of("完成复核后才允许领用"))).contains("暂未找到");
        assertThat(verify("开机", "直接开机", List.of("禁止直接开机"))).contains("暂未找到");
        assertThat(verify("limit", "Allowed", List.of("Not allowed"))).contains("No verifiable");
        var evidence = List.of("红标取3件，蓝标取6件。");
        assertThat(verify("取样", "红标取6件，蓝标取3件。", evidence)).contains("暂未找到");
        assertThat(verify("取样", "红标取6件", List.of("红标取3件", "蓝标取6件"))).contains("暂未找到");
        assertThat(verify("负责人", "仓储组", List.of("由仓储组负责"))).isEqualTo("仓储组");
    }
}

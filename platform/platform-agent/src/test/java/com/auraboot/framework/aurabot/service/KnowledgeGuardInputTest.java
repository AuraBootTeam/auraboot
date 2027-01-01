package com.auraboot.framework.aurabot.service;

import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeGuardInputTest {
    @Test void verifyNumbersAndMeasuresWithoutTreatingPartNumbersAsStandaloneValues() {
        for (String s : new String[]{"12,345.60", "±0.05 mm", "二点五小时", "0".repeat(5000), "允许使用"})
            assertThat(KnowledgeFactGuard.sensitive(s)).as(s).isTrue();
        assertThat(KnowledgeFactGuard.sensitive("XY234B")).isFalse();
        assertThat(KnowledgeFactGuard.sensitive("文本".repeat(5000))).isFalse();
    }
}

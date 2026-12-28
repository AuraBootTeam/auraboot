package com.auraboot.framework.meta.service;

import org.junit.jupiter.api.Test;
import java.util.Map;
import static org.assertj.core.api.Assertions.*;

class QuantityGapGuardTest {
    private final Map<String,String> spec = Map.of("quantity","order", "demand","total", "reason","note");
    private final Map<String,Object> input = Map.of("order",23, "total",60, "name","A");

    @Test void revisedProposalPreservesOriginalAndDoesNotChangeOtherFields() {
        assertThat(QuantityGapGuard.compare(spec, input, "37.000")).isNull();
        var revised = QuantityGapGuard.compare(spec, input, 52);
        assertThat(revised.needed()).isTrue();
        assertThat(revised.input()).containsEntry("order",8).containsEntry("name","A");
        assertThat(revised.summary()).contains("37 → 52","23 → 8");
        assertThat(input).containsEntry("order",23);
        assertThat(QuantityGapGuard.compare(spec, revised.input(), 52)).isNull();
        assertThat(QuantityGapGuard.compare(spec, revised.input(), 37).input()).containsEntry("order",23);
    }

    @Test void neverIssuesZeroOrGuessesAnUnavailableBalance() {
        assertThat(QuantityGapGuard.compare(spec, input, 60).needed()).isFalse();
        assertThat(QuantityGapGuard.compare(spec, input, 99).needed()).isFalse();
        assertThatThrownBy(() -> QuantityGapGuard.compare(spec, input, -1)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> QuantityGapGuard.compare(spec, input, null)).isInstanceOf(NumberFormatException.class);
        assertThatThrownBy(() -> QuantityGapGuard.compare(spec, input, "0.5")).isInstanceOf(ArithmeticException.class);
        assertThatThrownBy(() -> QuantityGapGuard.compare(spec, Map.of("order",23,"total",20), 4))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test void enforcesTransactionAndRejectsUnsafeConfiguration() {
        var guard = new QuantityGapGuard(null, null, null, null, null, null);
        var params = Map.of("transactionIsolation","serializable","quantityGap",spec);
        assertThatThrownBy(() -> guard.enforce(Map.of("type","create","handlerParams",params),"draft",input))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> guard.enforce(Map.of("type","create","handlerParams",Map.of("quantityGap",spec)),"draft",input))
                .isInstanceOf(IllegalArgumentException.class);
    }
}

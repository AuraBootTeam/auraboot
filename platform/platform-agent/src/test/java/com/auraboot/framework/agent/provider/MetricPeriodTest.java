package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedAggregation.Cell;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

class MetricPeriodTest {
    @Test void currencyLabelsAreResolvedOnlyToKnownCodes() {
        assertEquals("CNY", RelatedAggregation.currencyCode("人民币"));
        assertEquals("USD", RelatedAggregation.currencyCode("美元"));
        assertThrows(IllegalArgumentException.class, () -> RelatedAggregation.currencyCode("元"));
    }

    @Test void fiscalBoundaryUsesRequestedZoneAndPriorYear() {
        var now = Instant.parse("2026-01-31T16:00:00Z");
        var period = MetricPeriod.resolve(Map.of("field", "Date", "zone", "Asia/Shanghai",
                "unit", "quarter", "offset", -4, "fiscalMonth", 2), now);
        assertEquals("2025-02-01", period.start().toString());
        assertEquals("2025-05-01", period.end().toString());
        assertThrows(IllegalArgumentException.class, () -> period.bound(period.start(), "money"));
    }

    @Test void rollingDateIncludesTodayAndRespectsDaylightSaving() {
        var period = MetricPeriod.resolve(Map.of("field", "Date", "zone", "America/New_York",
                "unit", "rolling", "days", 1), Instant.parse("2026-03-08T18:00:00Z"));
        var start = (OffsetDateTime) period.bound(period.start(), "timestamp");
        var end = (OffsetDateTime) period.bound(period.end(), "timestamp");
        assertEquals(23, Duration.between(start, end).toHours());
    }

    @Test void ratioAndChangeUseExactOperandsAndKeepUndefinedDistinctFromZero() {
        var a = new Cell(BigDecimal.ONE, 3);
        var b = new Cell(BigDecimal.ONE, 6);
        var zero = new Cell(BigDecimal.ZERO, 1);
        var growth = new MetricFormula("growth", 0, 1);
        assertEquals("100", growth.evaluate(List.of(a, b)).display());
        assertEquals("-50", growth.evaluate(List.of(b, a)).display());
        assertNull(growth.evaluate(List.of(a, zero)));
        assertNull(growth.evaluate(Arrays.asList(null, b)));
        assertEquals("0", new MetricFormula("percent", 0, 1).evaluate(List.of(zero, a)).display());
        assertEquals("0.33333333", new MetricFormula("delta", 0, 1).evaluate(List.of(a, zero)).display());
    }
}

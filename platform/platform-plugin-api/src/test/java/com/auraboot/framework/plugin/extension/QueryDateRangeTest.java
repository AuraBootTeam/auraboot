package com.auraboot.framework.plugin.extension;

import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class QueryDateRangeTest {

    private record Request(String timezone) implements PluginHttpRequest {
        @Override public String method() { return "GET"; }
        @Override public String path() { return "/"; }
        @Override public Map<String, String> pathVars() { return Map.of(); }
        @Override public Map<String, List<String>> query() { return Map.of(); }
        @Override public String header(String name) {
            return QueryDateRange.TIMEZONE_HEADER.equals(name) ? timezone : null;
        }
        @Override public byte[] body() { return new byte[0]; }
    }

    @Test void usesTheRequestZoneAndBothLocalMidnightsAcrossDaylightSaving() {
        var request = new Request("America/Los_Angeles");

        var range = QueryDateRange.forRequest(request, ZoneId.of("Asia/Shanghai"), "2026-03-08", "2026-03-08");

        assertEquals(Instant.parse("2026-03-08T08:00:00Z"), range.fromInclusive());
        assertEquals(Instant.parse("2026-03-09T07:00:00Z"), range.untilExclusive());
        assertEquals(Duration.ofHours(23), Duration.between(range.fromInclusive(), range.untilExclusive()));
        assertTrue(range.contains(range.fromInclusive()));
        assertFalse(range.contains(range.untilExclusive()));
    }

    @Test void retainsOneSidedFiltersAndExplicitInstantBounds() {
        var request = new Request(null);
        var range = QueryDateRange.forRequest(request, ZoneId.of("Asia/Shanghai"), "", "2026-12-04");
        assertNull(range.fromInclusive());
        assertEquals(Instant.parse("2026-12-04T16:00:00Z"), range.untilExclusive());

        var instant = Instant.parse("2026-12-04T10:00:00Z");
        var exact = QueryDateRange.parse(instant.toString(), instant.toString(), ZoneOffset.UTC);
        assertTrue(exact.contains(instant));
        assertFalse(exact.contains(instant.plusNanos(1)));
    }

    @Test void rejectsInvalidDatesRangesAndRequestZones() {
        var request = new Request("invalid/zone");
        assertThrows(IllegalArgumentException.class, () ->
                QueryDateRange.forRequest(request, ZoneOffset.UTC, "2026-12-04", ""));
        assertThrows(IllegalArgumentException.class, () ->
                QueryDateRange.parse("2026-12-06", "2026-12-04", ZoneOffset.UTC));
        assertThrows(IllegalArgumentException.class, () ->
                QueryDateRange.parse("2026-02-30", "", ZoneOffset.UTC));
        assertFalse(QueryDateRange.forRequest(request, ZoneOffset.UTC, "", "").isBounded());
    }
}

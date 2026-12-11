package com.auraboot.framework.plugin.extension;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;

/** Optional instant bounds for filtering timestamp columns by a user's calendar dates. */
public record QueryDateRange(Instant fromInclusive, Instant untilExclusive) {

    public static final String TIMEZONE_HEADER = "X-Timezone";

    /** Resolve only the query timezone. The tenant remains the fallback for clients without a preference. */
    public static ZoneId resolveZone(String header, ZoneId fallback) {
        return header == null || header.isBlank() ? fallback : ZoneId.of(header);
    }

    public static QueryDateRange forRequest(PluginHttpRequest request, ZoneId tenantZone, String from, String through) {
        if (isMissing(from) && isMissing(through)) return new QueryDateRange(null, null);
        try {
            ZoneId fallback = tenantZone == null ? ZoneOffset.UTC : tenantZone;
            return parse(from, through, resolveZone(request.header(TIMEZONE_HEADER), fallback));
        } catch (DateTimeException failure) {
            throw new IllegalArgumentException("INVALID_QUERY", failure);
        }
    }

    public QueryDateRange {
        if (fromInclusive != null && untilExclusive != null && !fromInclusive.isBefore(untilExclusive)) {
            throw new IllegalArgumentException("INVALID_QUERY");
        }
    }

    /** Calendar end dates are inclusive. Explicit instant end bounds retain inclusive API semantics. */
    public static QueryDateRange parse(String from, String through, ZoneId zone) {
        try {
            return new QueryDateRange(boundary(from, zone, false), boundary(through, zone, true));
        } catch (DateTimeException failure) {
            throw new IllegalArgumentException("INVALID_QUERY", failure);
        }
    }

    public boolean isBounded() {
        return fromInclusive != null || untilExclusive != null;
    }

    public boolean contains(Instant instant) {
        return (fromInclusive == null || !instant.isBefore(fromInclusive))
                && (untilExclusive == null || instant.isBefore(untilExclusive));
    }

    private static boolean isMissing(String value) {
        return value == null || value.isBlank();
    }

    private static Instant boundary(String value, ZoneId zone, boolean end) {
        if (isMissing(value)) return null;
        if (value.length() == 10) {
            LocalDate date = LocalDate.parse(value);
            return (end ? date.plusDays(1) : date).atStartOfDay(zone).toInstant();
        }
        Instant instant = Instant.parse(value);
        return end ? instant.plusNanos(1) : instant;
    }
}

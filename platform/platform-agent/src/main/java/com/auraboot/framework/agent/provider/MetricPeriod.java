package com.auraboot.framework.agent.provider;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.Map;
import java.util.Set;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** Local business dates with inclusive start and exclusive end. Resolve all periods against one instant. */
record MetricPeriod(String field, LocalDate start, LocalDate end, ZoneId zone) {
    static MetricPeriod resolve(Object raw, Instant now) {
        if (!(raw instanceof Map<?, ?> spec)
                || !Set.of("field", "unit", "offset", "zone", "fiscalMonth", "days", "start", "end").containsAll(spec.keySet())
                || !(spec.get("field") instanceof String field) || field.isBlank()
                || !(spec.get("unit") instanceof String unit)) {
            throw unavailable();
        }
        ZoneId zone = spec.containsKey("zone") ? ZoneId.of(RelatedAggregation.title(spec.get("zone"))) : ZoneId.systemDefault();
        LocalDate today = now.atZone(zone).toLocalDate();
        if ("range".equals(unit)) {
            if (spec.containsKey("offset") || spec.containsKey("days") || spec.containsKey("fiscalMonth")) {
                throw unavailable();
            }
            var start = LocalDate.parse(RelatedAggregation.title(spec.get("start")));
            var end = LocalDate.parse(RelatedAggregation.title(spec.get("end")));
            if (!end.isAfter(start) || end.isAfter(start.plusYears(10))) {
                throw unavailable();
            }
            return new MetricPeriod(field, start, end, zone);
        }
        int offset = integer(spec, "offset", 0, -120, 0);
        if (spec.containsKey("start") || spec.containsKey("end")
                || spec.containsKey("days") != "rolling".equals(unit)
                || spec.containsKey("fiscalMonth") && !Set.of("quarter", "year").contains(unit)) {
            throw unavailable();
        }
        if ("rolling".equals(unit)) {
            int days = integer(spec, "days", 1, 1, 3660);
            var end = today.plusDays(1).plusDays((long) offset * days);
            return new MetricPeriod(field, end.minusDays(days), end, zone);
        }
        if ("week".equals(unit)) {
            var start = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)).plusWeeks(offset);
            return new MetricPeriod(field, start, start.plusWeeks(1), zone);
        }
        int months = switch (unit) {
            case "month" -> 1;
            case "quarter" -> 3;
            case "year" -> 12;
            default -> throw unavailable();
        };
        int fiscal = integer(spec, "fiscalMonth", 1, 1, 12);
        int elapsed = Math.floorMod(today.getMonthValue() - fiscal, months);
        var start = today.withDayOfMonth(1).minusMonths(elapsed).plusMonths((long) offset * months);
        return new MetricPeriod(field, start, start.plusMonths(months), zone);
    }

    private static int integer(Map<?, ?> spec, String key, int fallback, int min, int max) {
        int value = spec.containsKey(key) ? RelatedAggregation.number(spec.get(key)).intValueExact() : fallback;
        if (value < min || value > max) {
            throw unavailable();
        }
        return value;
    }

    Object bound(LocalDate date, String type) {
        return switch (type) {
            case "date" -> date;
            case "datetime", "timestamp" -> date.atStartOfDay(zone).toOffsetDateTime();
            default -> throw unavailable();
        };
    }

    String caption() {
        return field + " [" + start + ", " + end + ") " + zone;
    }
}

package com.auraboot.framework.numbering;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

record BusinessNumberRule(String prefix, DateTimeFormatter date, String format,
                          ZoneId zone, int serialWidth, Reset reset) {
    private static final Set<String> KEYS = Set.of("prefix", "datePattern", "format", "zoneId", "serialWidth", "reset");
    private static final Pattern DATE_PATTERN = Pattern.compile(
            "(?=.*yy)(?=.*MM)(?=.*dd)(?:yyyy|yy|MM|dd)(?:[-_.]?(?:yyyy|yy|MM|dd)){2}");
    private static final Set<String> PARTS = Set.of("{prefix}", "{date}", "{serial}");

    static BusinessNumberRule read(String series, Object raw) {
        if (!(raw instanceof Map<?, ?> rule) || !rule.keySet().equals(KEYS)
                || !(rule.get("prefix") instanceof String prefix) || !prefix.matches("[A-Za-z0-9]{1,24}")
                || !(rule.get("datePattern") instanceof String datePattern) || !DATE_PATTERN.matcher(datePattern).matches()
                || !(rule.get("format") instanceof String format) || !validFormat(format)
                || !(rule.get("zoneId") instanceof String zone)
                || !(rule.get("serialWidth") instanceof Integer width) || width < 1 || width > 19
                || !(rule.get("reset") instanceof String reset)) {
            throw new IllegalArgumentException("Invalid business numbering rule for " + series);
        }
        return new BusinessNumberRule(prefix, DateTimeFormatter.ofPattern(datePattern, Locale.ROOT),
                format, ZoneId.of(zone), width, Reset.valueOf(reset.toUpperCase(Locale.ROOT)));
    }

    private static boolean validFormat(String format) {
        if (!format.matches("(?:\\{(?:prefix|date|serial)\\})(?:[-_.]?(?:\\{(?:prefix|date|serial)\\})){2}")) {
            return false;
        }
        return PARTS.stream().allMatch(format::contains);
    }

    LocalDate businessDate(Instant occurredAt) {
        return occurredAt.atZone(zone).toLocalDate();
    }

    String render(LocalDate businessDate, long number) {
        String serial = Long.toString(number);
        return format.replace("{prefix}", prefix).replace("{date}", date.format(businessDate))
                .replace("{serial}", "0".repeat(Math.max(0, serialWidth - serial.length())) + serial);
    }

    enum Reset {
        DAILY, MONTHLY, YEARLY, NEVER;

        LocalDate periodStart(LocalDate day) {
            return switch (this) {
                case DAILY -> day;
                case MONTHLY -> day.withDayOfMonth(1);
                case YEARLY -> day.withDayOfYear(1);
                case NEVER -> LocalDate.of(1, 1, 1);
            };
        }
    }
}

package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import java.math.BigDecimal;
import java.util.*;

/** Compare raw values only. Repeated headers may repeat a value, never disambiguate a series. */
public final class MetricWatch {
    public record Observation(
            String cell,
            String rule,
            String prior,
            String current,
            int streak,
            boolean triggered,
            String phase,
            String resolution) {
        Observation advance(String expected, String reason) {
            require(triggered && phase.equals(expected), 409, "STALE_ALERT");
            var next =
                    switch (phase) {
                        case "OPEN" -> "TRACKING";
                        case "TRACKING" -> "REVIEW";
                        case "REVIEW" -> "CLOSED";
                        default -> throw new Problem(409, "ALERT_CLOSED");
                    };
            if (next.equals("REVIEW"))
                require(
                        reason != null && !reason.isBlank() && reason.length() <= 500,
                        422,
                        "RESOLUTION");
            return new Observation(
                    cell,
                    rule,
                    prior,
                    current,
                    streak,
                    true,
                    next,
                    next.equals("REVIEW") ? reason.strip() : resolution);
        }
    }

    static void validate(Policy policy) {
        if (policy == null) return;
        require(policy.keep() == null || Set.of(1, 3).contains(policy.keep()), 422, "KEEP_FILES");
        if (policy.rule() == null) return;
        require(
                policy.cell() != null
                        && !policy.cell().isBlank()
                        && policy.cell().length() <= 128
                        && Set.of("GT", "LT", "RISE", "FALL", "PRESENT").contains(policy.rule()),
                422,
                "WATCH_RULE");
        if (Set.of("GT", "LT").contains(policy.rule()))
            require(decimal(policy.limit()) != null, 422, "WATCH_LIMIT");
    }

    static BigDecimal decimal(String s) {
        return s != null && s.matches("-?[0-9]{1,64}([.][0-9]{1,32})?") ? new BigDecimal(s) : null;
    }

    static String value(Seal seal, String cell) {
        if (seal.noData()) return null;
        var values =
                seal.plan().pages().stream()
                        .flatMap(p -> p.lines().stream())
                        .flatMap(l -> l.boxes().stream())
                        .filter(b -> cell.equals(b.id()))
                        .map(b -> Arrays.asList(b.row(), b.column(), b.raw()))
                        .distinct()
                        .limit(2)
                        .toList();
        return values.size() == 1 ? (String) values.getFirst().get(2) : null;
    }

    static Observation evaluate(Policy p, String raw, Observation old) {
        validate(p);
        var now = decimal(raw);
        String previous = old == null ? null : old.current();
        var before = decimal(previous);
        int streak = 0;
        if (now != null
                && before != null
                && (p.rule().equals("RISE")
                        ? now.compareTo(before) > 0
                        : now.compareTo(before) < 0)) streak = Math.min(2, old.streak() + 1);
        boolean hit =
                now != null
                        && switch (p.rule()) {
                            case "GT" -> now.compareTo(decimal(p.limit())) > 0;
                            case "LT" -> now.compareTo(decimal(p.limit())) < 0;
                            case "PRESENT" -> true;
                            default -> streak >= 2;
                        };
        return new Observation(
                p.cell(),
                p.rule(),
                previous,
                now == null ? null : raw,
                streak,
                hit,
                hit ? "OPEN" : "SKIPPED",
                null);
    }
}

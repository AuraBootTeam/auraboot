package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;

/** End-of-day balances for one authorized resource, in one consistent unit. */
final class BalanceProjection {
    record Flow(LocalDate day, BigDecimal amount, String unit, boolean incoming, String label) {}

    record Point(
            LocalDate day,
            BigDecimal incoming,
            BigDecimal outgoing,
            BigDecimal closing,
            BigDecimal shortage,
            BigDecimal bufferGap,
            List<String> exposed) {}

    static BigDecimal remaining(BigDecimal original, BigDecimal completed) {
        if (original.signum() <= 0 || completed.signum() < 0 || completed.compareTo(original) > 0) {
            throw unavailable();
        }
        return original.subtract(completed);
    }

    static List<Point> calculate(
            LocalDate start,
            int days,
            BigDecimal opening,
            BigDecimal safety,
            String unit,
            List<Flow> events) {
        if (days < 1 || days > 90 || safety.signum() < 0 || unit.isBlank()) {
            throw unavailable();
        }
        var grouped = new TreeMap<LocalDate, List<Flow>>();
        var end = start.plusDays(days);
        for (var e : events) {
            if (!e.day().isBefore(end)) {
                continue;
            }
            if (e.amount().signum() < 0 || e.label().isBlank()) {
                throw unavailable();
            }
            if (e.amount().signum() == 0) {
                continue;
            }
            // A missed promise is not supply. Outstanding past demand is due immediately.
            if (e.day().isBefore(start) && e.incoming()) {
                continue;
            }
            var day = e.day().isBefore(start) ? start : e.day();
            if (!unit.equals(e.unit())) {
                var source = MetricUnits.UNITS.get(e.unit());
                var target = MetricUnits.UNITS.get(unit);
                if (source == null || target == null || !source.family().equals(target.family())) {
                    throw unavailable();
                }
                var amount =
                        e.amount()
                                .multiply(BigDecimal.valueOf(source.scale()))
                                .divide(BigDecimal.valueOf(target.scale()));
                e = new Flow(day, amount, unit, e.incoming(), e.label());
            }
            grouped.computeIfAbsent(day, k -> new ArrayList<>()).add(e);
        }
        var result = new ArrayList<Point>();
        var balance = opening;
        for (var day = start; day.isBefore(end); day = day.plusDays(1)) {
            var added = BigDecimal.ZERO;
            var used = BigDecimal.ZERO;
            var demand = new ArrayList<String>();
            for (var e : grouped.getOrDefault(day, List.of())) {
                if (e.incoming()) {
                    added = added.add(e.amount());
                } else {
                    used = used.add(e.amount());
                    demand.add(e.label());
                }
            }
            balance = balance.add(added).subtract(used);
            demand.sort(String::compareTo);
            result.add(
                    new Point(
                            day,
                            added,
                            used,
                            balance,
                            balance.negate().max(BigDecimal.ZERO),
                            safety.subtract(balance).max(BigDecimal.ZERO),
                            balance.signum() < 0 ? List.copyOf(demand) : List.of()));
        }
        return result;
    }
}

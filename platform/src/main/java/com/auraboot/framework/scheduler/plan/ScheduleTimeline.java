package com.auraboot.framework.scheduler.plan;

import org.springframework.scheduling.support.CronExpression;

import java.time.*;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;

/**
 * Pure shadow planner. The caller supplies the business database clock and a cursor belonging to
 * one definition revision. A projection has no authority to invoke handlers or advance storage.
 */
public sealed interface ScheduleTimeline {
    enum Misfire { SKIP, ONCE, CATCH_UP }

    /** Late ticks within grace are normal. Older ticks outside the reviewed window require review. */
    record Limits(Duration grace, Duration window, int batch) {
        public Limits {
            if (grace.isNegative() || window.compareTo(grace) < 0 || batch < 1 || batch > 1024)
                throw new IllegalArgumentException("Invalid recovery limits");
        }
    }

    /** [from, until) contains the skipped or coalesced ticks, excluding any accepted tick. */
    record Omitted(Instant from, Instant until, Misfire reason) {
        public Omitted {
            if (!from.isBefore(until) || reason == null || reason == Misfire.CATCH_UP)
                throw new IllegalArgumentException("Invalid omitted range");
        }
    }

    record Projection(List<Instant> ticks, Optional<Instant> next, Optional<Omitted> omitted) {
        public Projection {
            ticks = List.copyOf(ticks);
            Objects.requireNonNull(next);
            Objects.requireNonNull(omitted);
        }
    }

    /** First logical occurrence strictly after the supplied boundary. */
    Optional<Instant> after(Instant boundary);

    record Once(Instant fireAt) implements ScheduleTimeline {
        public Once { Objects.requireNonNull(fireAt, "Missing persisted fire time"); }

        @Override public Optional<Instant> after(Instant boundary) {
            return fireAt.isAfter(boundary) ? Optional.of(fireAt) : Optional.empty();
        }
    }

    /** Anchor is occurrence zero. JVM start time must never be used as a substitute. */
    record Interval(Instant anchor, long periodMillis) implements ScheduleTimeline {
        public Interval {
            Objects.requireNonNull(anchor, "Missing persisted anchor");
            if (periodMillis < 1) throw new IllegalArgumentException("Invalid interval");
        }

        @Override public Optional<Instant> after(Instant boundary) {
            if (anchor.isAfter(boundary)) return Optional.of(anchor);
            long elapsed = Duration.between(anchor, boundary).toMillis();
            return Optional.of(anchor.plusMillis(Math.addExact(elapsed - elapsed % periodMillis, periodMillis)));
        }
    }

    record Cron(CronExpression expression, ZoneId zone) implements ScheduleTimeline {
        public Cron {
            Objects.requireNonNull(expression);
            Objects.requireNonNull(zone);
        }

        public static Cron resolve(String rule, String explicitZone, ZoneId tenantZone) {
            ZoneId zone = explicitZone == null || explicitZone.isBlank()
                    ? Objects.requireNonNullElse(tenantZone, ZoneId.of("UTC")) : ZoneId.of(explicitZone);
            return new Cron(CronExpression.parse(rule), zone);
        }

        @Override public Optional<Instant> after(Instant boundary) {
            var local = LocalDateTime.ofInstant(boundary, zone);
            // Search wall time, not the JVM default zone. Skip whole gaps and second passes through
            // overlaps in one step, including zones whose transition is not a whole hour.
            for (int transitions = 0; transitions < 16; transitions++) {
                var candidate = expression.next(local);
                if (candidate == null) return Optional.empty();
                var offsets = zone.getRules().getValidOffsets(candidate);
                if (!offsets.isEmpty()) {
                    var first = candidate.toInstant(offsets.getFirst());
                    if (first.isAfter(boundary)) return Optional.of(first);
                }
                var change = zone.getRules().getTransition(candidate);
                if (change == null) throw new IllegalStateException("Non-increasing cron occurrence");
                local = (change.isGap() ? change.getDateTimeAfter() : change.getDateTimeBefore()).minusNanos(1);
            }
            throw new IllegalStateException("Cron transition review required");
        }
    }

    default Projection project(Instant cursor, Instant databaseNow, Misfire policy, Limits limits) {
        Objects.requireNonNull(policy);
        Objects.requireNonNull(limits);
        if (!after(cursor.minusNanos(1)).equals(Optional.of(cursor)))
            throw new IllegalArgumentException("Cursor does not match the reviewed definition");
        if (cursor.isAfter(databaseNow))
            return new Projection(List.of(), Optional.of(cursor), Optional.empty());
        if (Duration.between(cursor, databaseNow).compareTo(limits.window()) > 0)
            throw new IllegalStateException("Recovery window exceeded");
        var next = Optional.of(cursor);
        Optional<Omitted> omitted = Optional.empty();
        var timely = databaseNow.minus(limits.grace());
        if (cursor.isBefore(timely) && policy == Misfire.SKIP) {
            next = after(timely.minusNanos(1));
            omitted = Optional.of(new Omitted(cursor, timely, policy));
        } else if (cursor.isBefore(timely) && policy == Misfire.ONCE) {
            Instant latest = latestDue(cursor, databaseNow);
            if (latest.isAfter(cursor)) omitted = Optional.of(new Omitted(cursor, latest, policy));
            return new Projection(List.of(latest), after(latest), omitted);
        }
        var ticks = new ArrayList<Instant>();
        while (next.isPresent() && !next.get().isAfter(databaseNow) && ticks.size() < limits.batch()) {
            ticks.add(next.get());
            next = after(next.get());
        }
        return new Projection(ticks, next, omitted);
    }

    private Instant latestDue(Instant cursor, Instant now) {
        if (this instanceof Interval interval) return after(now).orElseThrow().minusMillis(interval.periodMillis());
        if (this instanceof Once) return cursor;
        // Cron ticks have whole-second precision. "There is a tick after t, through now"
        // is monotonic even on clock-change days. Bound the search by the width of epoch seconds.
        long low = cursor.getEpochSecond(), high = now.getEpochSecond();
        while (low < high) {
            long middle = low + (high - low) / 2;
            var tick = after(Instant.ofEpochSecond(middle));
            if (tick.isPresent() && !tick.get().isAfter(now)) low = tick.get().getEpochSecond();
            else high = middle;
        }
        return Instant.ofEpochSecond(low);
    }
}

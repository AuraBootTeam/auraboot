package com.auraboot.framework.scheduler.plan;

import com.auraboot.framework.scheduler.plan.ScheduleTimeline.*;
import org.junit.jupiter.api.Test;
import org.springframework.scheduling.support.CronTrigger;
import org.springframework.scheduling.support.SimpleTriggerContext;

import java.time.*;
import java.util.List;

import static com.auraboot.framework.scheduler.plan.ScheduleTimeline.Misfire.*;
import static org.assertj.core.api.Assertions.*;

class ScheduleTimelineTest {
    private static final Instant BASE = Instant.parse("2026-12-29T10:00:00Z");
    private static final Limits LIMITS = new Limits(Duration.ofSeconds(1), Duration.ofDays(10), 2);
    private static final Interval RATE = new Interval(BASE, 30_000);

    @Test void fixedAnchorAcrossStartsAndSubmillisecondBoundary() {
        for (int start : List.of(0, 7, 19))
            assertThat(RATE.after(BASE.plusSeconds(start))).contains(BASE.plusSeconds(30));
        Instant precise = BASE.plusNanos(123_000);
        var interval = new Interval(precise, 1);
        assertThat(interval.after(precise.minusNanos(1))).contains(precise);
        assertThat(interval.after(precise.plusNanos(999_999))).contains(precise.plusMillis(1));
        assertThat(interval.after(precise.plusMillis(1))).contains(precise.plusMillis(2));
    }

    @Test void catchUpContinuesAtFirstUnacceptedOccurrence() {
        Instant now = BASE.plusSeconds(90);
        var first = RATE.project(BASE, now, CATCH_UP, LIMITS);
        assertThat(first.ticks()).containsExactly(BASE, BASE.plusSeconds(30));
        var second = RATE.project(first.next().orElseThrow(), now, CATCH_UP, LIMITS);
        assertThat(second.ticks()).containsExactly(BASE.plusSeconds(60), now);
        assertThat(second.next()).contains(now.plusSeconds(30));
        assertThat(second.omitted()).isEmpty();
    }

    @Test void skipPreservesTimelyBoundaryAndOnceTakesLatestOnly() {
        var now = BASE.plusSeconds(61);
        var skipped = RATE.project(BASE,now,SKIP,LIMITS);
        assertThat(skipped.ticks()).containsExactly(BASE.plusSeconds(60));
        assertThat(skipped.omitted()).contains(new Omitted(BASE,BASE.plusSeconds(60),SKIP));
        var merged = RATE.project(BASE,now,ONCE,LIMITS);
        assertThat(merged.ticks()).containsExactly(BASE.plusSeconds(60));
        assertThat(merged.omitted()).contains(new Omitted(BASE,BASE.plusSeconds(60),ONCE));
        assertThat(merged.next()).contains(BASE.plusSeconds(90));
    }

    @Test void onceHasNoSyntheticRestartTime() {
        var plan = new Once(BASE);
        assertThat(plan.project(BASE,BASE.minusNanos(1),SKIP,LIMITS).next()).contains(BASE);
        assertThat(plan.project(BASE,BASE,SKIP,LIMITS).ticks()).containsExactly(BASE);
        assertThat(plan.project(BASE,BASE.plusSeconds(3),SKIP,LIMITS).ticks()).isEmpty();
        assertThat(plan.project(BASE,BASE.plusSeconds(3),ONCE,LIMITS).next()).isEmpty();
        assertThatNullPointerException().isThrownBy(()->new Once(null));
    }

    @Test void cronMatchesSpringLocalPlanOutsideTransitions() {
        String rule = "0 0 2 * * ?";
        for (var zone : List.of(ZoneId.of("Asia/Shanghai"),ZoneId.of("UTC"),ZoneId.of("Australia/Lord_Howe"))) {
            var context = new SimpleTriggerContext(Clock.fixed(BASE,ZoneOffset.UTC));
            var plan = Cron.resolve(rule,null,zone);
            assertThat(plan.after(BASE)).contains(new CronTrigger(rule,zone).nextExecution(context));
        }
        assertThat(Cron.resolve(rule,"Asia/Tokyo",ZoneId.of("UTC")).zone()).isEqualTo(ZoneId.of("Asia/Tokyo"));
        assertThat(Cron.resolve(rule," ",null).zone()).isEqualTo(ZoneId.of("UTC"));
        assertThatThrownBy(()->Cron.resolve(rule,"invalid-zone",null)).isInstanceOf(DateTimeException.class);
    }

    @Test void dstGapDoesNotInventAnOccurrence() {
        var plan = Cron.resolve("0 30 2 * * *","America/New_York",null);
        assertThat(plan.after(Instant.parse("2026-03-08T05:00:00Z"))).contains(Instant.parse("2026-03-09T06:30:00Z"));
        var halfHour = Cron.resolve("0 15,30 2 * * *","Australia/Lord_Howe",null);
        assertThat(halfHour.after(Instant.parse("2026-10-03T15:00:00Z"))).contains(Instant.parse("2026-10-03T15:30:00Z"));
    }

    @Test void dstOverlapUsesFirstOccurrenceEvenAfterRestartInSecondHour() {
        var plan = Cron.resolve("0 30 1 * * *","America/New_York",null);
        Instant first = Instant.parse("2026-11-01T05:30:00Z");
        assertThat(plan.after(first.minusSeconds(1))).contains(first);
        assertThat(plan.after(first)).contains(Instant.parse("2026-11-02T06:30:00Z"));
        assertThat(plan.after(first.plusSeconds(2100))).contains(Instant.parse("2026-11-02T06:30:00Z"));
        assertThat(plan.project(first.minusSeconds(86400),first.plusSeconds(3600),ONCE,LIMITS).ticks()).containsExactly(first);
        assertThatIllegalArgumentException().isThrownBy(()->plan.project(first.plusSeconds(3600),first,ONCE,LIMITS));
    }

    @Test void boundedCoalescingAcrossManySecondsAndSparseSchedules() {
        var frequent = Cron.resolve("* * * * * *","UTC",null);
        var now = BASE.plusSeconds(800_000);
        assertThat(frequent.project(BASE,now.plusMillis(600),ONCE,LIMITS).ticks()).containsExactly(now);
        var weekly = Cron.resolve("0 0 10 * * TUE","UTC",null);
        assertThat(weekly.project(BASE,now,ONCE,LIMITS).ticks()).containsExactly(BASE.plus(Duration.ofDays(7)));
    }

    @Test void unknownOrInconsistentHistoryRequiresReview() {
        assertThatIllegalStateException().isThrownBy(()->RATE.project(BASE,BASE.plus(Duration.ofDays(11)),SKIP,LIMITS));
        assertThatIllegalArgumentException().isThrownBy(()->RATE.project(BASE.plusMillis(2),BASE,ONCE,LIMITS));
        assertThatIllegalArgumentException().isThrownBy(()->new Interval(BASE,0));
        assertThatIllegalArgumentException().isThrownBy(()->new Limits(Duration.ZERO,Duration.ZERO,0));
        assertThatIllegalArgumentException().isThrownBy(()->new Limits(Duration.ofSeconds(1),Duration.ZERO,1));
    }
}

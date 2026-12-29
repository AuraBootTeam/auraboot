package com.auraboot.framework.agent.provider;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.agent.provider.DeadlineIndex.Fact;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;

class DeadlineIndexTest {
    @Test
    void correctionMoveDeletionAndReplayRecomputeOnlyChangedParents() {
        var one = new Fact("1", "A", BigDecimal.ONE, null);
        var two = new Fact("2", "B", BigDecimal.TEN, null);
        var later = new Fact("3", "A", BigDecimal.ZERO, LocalDate.of(2027, 1, 1));
        var input = List.of(one, two, later);
        var baseline = DeadlineIndex.reduce(null, input);
        assertEquals(Set.of("A", "B"), baseline.affected());
        var unchanged = DeadlineIndex.reduce(baseline, List.of(two, later, one));
        assertTrue(unchanged.affected().isEmpty());
        var changed = DeadlineIndex.reduce(unchanged, List.of(one, two));
        assertEquals(Set.of("A"), changed.affected());
        assertNull(changed.totals().get("A").deadline());
        var moved =
                DeadlineIndex.reduce(
                        changed, List.of(new Fact("1", "B", BigDecimal.ONE, null), two));
        assertEquals(Set.of("A", "B"), moved.affected());
        assertFalse(moved.totals().containsKey("A"));
        assertEquals(new BigDecimal("11"), moved.totals().get("B").amount());
        assertThrows(
                IllegalArgumentException.class,
                () -> DeadlineIndex.reduce(null, List.of(one, one)));
    }

    @Test
    void compareIndependentFullRecalculationForRandomEdits() {
        var random = new Random(1701);
        var live = new HashMap<String, Fact>();
        DeadlineIndex.Frame previous = null;
        for (int step = 0; step < 1000; step++) {
            var key = String.valueOf(random.nextInt(60));
            if (random.nextBoolean()) live.remove(key);
            else
                live.put(
                        key,
                        new Fact(
                                key,
                                "parent" + random.nextInt(11),
                                BigDecimal.valueOf(random.nextInt(1000)),
                                LocalDate.ofEpochDay(random.nextInt(1000))));
            previous =
                    DeadlineIndex.reduce(
                            step % 12 == 0 ? null : previous, List.copyOf(live.values()));
            var frame = previous;
            var groups =
                    live.values().stream()
                            .collect(java.util.stream.Collectors.groupingBy(Fact::parent));
            assertEquals(groups.keySet(), frame.totals().keySet());
            groups.forEach(
                    (parent, values) -> {
                        var total = frame.totals().get(parent);
                        assertEquals(
                                values.stream()
                                        .map(Fact::amount)
                                        .reduce(BigDecimal.ZERO, BigDecimal::add),
                                total.amount());
                        assertEquals(
                                values.stream()
                                        .map(Fact::deadline)
                                        .max(Comparator.naturalOrder())
                                        .orElseThrow(),
                                total.deadline());
                    });
        }
    }

    @Test
    void balanceIsExactAndImpossibleAmountsFailClosed() {
        assertEquals(
                new BigDecimal("0.01"),
                DeadlinePlan.balance(new BigDecimal("1.01"), BigDecimal.ONE));
        assertThrows(
                IllegalArgumentException.class,
                () -> DeadlinePlan.balance(BigDecimal.ONE, BigDecimal.TEN));
        assertThrows(
                IllegalArgumentException.class,
                () -> DeadlinePlan.balance(BigDecimal.TEN, BigDecimal.ONE.negate()));
    }
}

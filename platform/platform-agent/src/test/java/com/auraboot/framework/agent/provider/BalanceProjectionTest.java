package com.auraboot.framework.agent.provider;

import static org.junit.jupiter.api.Assertions.*;

import static java.math.BigDecimal.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;

class BalanceProjectionTest {
    @Test
    void exactUnitConversionBeforeSummation() {
        var day = LocalDate.of(2028, 2, 29);
        var result =
                BalanceProjection.calculate(
                        day,
                        1,
                        ZERO,
                        ZERO,
                        "千克",
                        List.of(
                                new BalanceProjection.Flow(day, ONE, "吨", true, "到货"),
                                new BalanceProjection.Flow(day, valueOf(1250), "克", false, "领料")));
        assertEquals(0, new BigDecimal("998.75").compareTo(result.getFirst().closing()));
    }

    @Test
    void cannotConvertMassIntoLength() {
        var day = LocalDate.of(2028, 2, 29);
        assertThrows(
                IllegalArgumentException.class,
                () ->
                        BalanceProjection.calculate(
                                day,
                                1,
                                ZERO,
                                ZERO,
                                "米",
                                List.of(new BalanceProjection.Flow(day, ONE, "吨", true, "到货"))));
    }

    private final LocalDate start = LocalDate.of(2028, 2, 26);

    private BalanceProjection.Flow flow(int offset, int amount, boolean in, String title) {
        return new BalanceProjection.Flow(start.plusDays(offset), valueOf(amount), "件", in, title);
    }

    @Test
    void lateReceiptCannotEraseAnEarlierRisk() {
        var points =
                BalanceProjection.calculate(
                        start,
                        14,
                        valueOf(100),
                        valueOf(20),
                        "件",
                        List.of(
                                flow(2, 60, false, "1"),
                                flow(4, 80, true, "R"),
                                flow(6, 150, false, "2"),
                                flow(9, 100, true, "R2"),
                                flow(14, 1000, false, "excluded")));
        assertEquals(14, points.size());
        assertEquals(valueOf(30), points.get(6).shortage());
        assertEquals(valueOf(50), points.get(6).bufferGap());
        assertEquals(List.of("2"), points.get(6).exposed());
        assertEquals(valueOf(70), points.getLast().closing());
    }

    @Test
    void sameDayOrdersHaveNoInventedPriority() {
        var points =
                BalanceProjection.calculate(
                        start,
                        1,
                        new BigDecimal("5.5"),
                        ZERO,
                        "件",
                        List.of(
                                flow(-1, 100, true, "past"),
                                flow(-1, 3, false, "2"),
                                flow(0, 1, true, "today"),
                                flow(0, 4, false, "1")));
        assertEquals(new BigDecimal("0.5"), points.getFirst().shortage());
        assertEquals(List.of("1", "2"), points.getFirst().exposed());
    }

    @Test
    void rejectsDifferentUnitsNegativeQuantitiesAndUnboundedWindows() {
        assertThrows(
                IllegalArgumentException.class,
                () ->
                        BalanceProjection.calculate(
                                start, 1, ONE, ONE, "箱", List.of(flow(0, 1, false, "X"))));
        assertThrows(
                IllegalArgumentException.class,
                () ->
                        BalanceProjection.calculate(
                                start, 1, ONE, ONE, "件", List.of(flow(0, -1, true, "X"))));
        assertThrows(
                IllegalArgumentException.class,
                () -> BalanceProjection.calculate(start, 91, ONE, ZERO, "件", List.of()));
    }

    @Test
    void randomSeriesAgainstIndependentCumulativeSums() {
        var rng = new Random(713);
        for (int i = 0; i < 1000; i++) {
            var events = new ArrayList<BalanceProjection.Flow>();
            for (int j = 0; j < 30; j++)
                events.add(flow(rng.nextInt(20) - 2, rng.nextInt(100), rng.nextBoolean(), "单" + j));
            var series = BalanceProjection.calculate(start, 14, valueOf(42), TEN, "件", events);
            for (var point : series) {
                var expected = valueOf(42);
                for (var e : events) {
                    if (e.day().isAfter(point.day())) continue;
                    if (!e.incoming()) expected = expected.subtract(e.amount());
                    else if (!e.day().isBefore(start)) expected = expected.add(e.amount());
                }
                assertEquals(expected, point.closing());
                assertEquals(TEN.subtract(expected).max(ZERO), point.bufferGap());
            }
        }
    }
}

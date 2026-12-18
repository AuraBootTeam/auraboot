package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.AnnualBudget.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;

class AnnualBudgetTest {
    @Test
    void aggregatesOnlyPostedAmountsByIdentityAcrossSameNamedBranches() {
        var root = new Department("1", "HQ");
        var east = new Department("2", "Sales");
        var west = new Department("3", "Sales");
        var owners =
                List.of(
                        new Owner(1, "a", "A", List.of(root, east)),
                        new Owner(2, "b", "B", List.of(root, west)),
                        new Owner(3, "c", "C", List.of(root, east)));
        var a =
                new Assignment(
                        owners, LocalDate.of(2027, 1, 1), "main", "amount", 1, java.util.Map.of());
        var rows =
                List.of(
                        new Progress("A", List.of(), "POSTED", "10000000000000000.01"),
                        new Progress("B", List.of(), "POSTED", "-0.02"),
                        new Progress("C", List.of(), "PENDING", null));
        var panel = panel(a, rows, false, false, 2);
        assertEquals(4, panel.totals().size());
        assertEquals(new Total(List.of(), 2, 3, "9999999999999999.99"), panel.totals().getFirst());
        assertEquals(
                new Total(List.of("HQ", "Sales"), 1, 2, "10000000000000000.01"),
                panel.totals().get(2));
        assertEquals("-0.02", panel.totals().getLast().amount());
    }
}

package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.AnnualBudget.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

class AnnualBudgetTest {
    @Test
    void batchChecksRequireBothEmployeeAndMemberAndKeepSharedPathsSeparate() {
        var path = List.of(new Department("root", "HQ"), new Department("leaf", "Branch"));
        var owners =
                List.of(
                        new Owner(1, "e1", "A", path),
                        new Owner(2, "e2", "B", path),
                        new Owner(3, "e3", "C", path),
                        new Owner(4, "e4", "D", path));
        var rows =
                List.<Map<String, Object>>of(
                        Map.of("member", 1L, "employee", "e1", "pid", "root"),
                        Map.of("member", 2L, "employee", "e2", "pid", "other"),
                        Map.of("member", 3L, "employee", "new", "pid", "root"),
                        Map.of("member", 1L, "employee", "e1", "pid", "leaf", "parent", "root"),
                        Map.of("member", 2L, "employee", "e2", "pid", "leaf", "parent", "other"),
                        Map.of("member", 3L, "employee", "new", "pid", "leaf", "parent", "root"));
        assertEquals(Map.of(1L, true, 2L, false, 3L, false, 4L, false), checkPaths(owners, rows));
    }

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

    @Test
    void compareUsesBranchIdentityAndExactArithmetic() {
        var left = new Owner(1, "a", "A", List.of(new Department("1", "Sales")));
        var right = new Owner(2, "b", "B", List.of(new Department("2", "Sales")));
        var before =
                new Assignment(
                        List.of(left, right),
                        LocalDate.now(),
                        "main",
                        "amount",
                        0,
                        java.util.Map.of());
        var after =
                new Assignment(
                        List.of(right), LocalDate.now(), "main", "amount", 0, java.util.Map.of());
        var old =
                panel(
                        before,
                        List.of(
                                new Progress("A", List.of(), "POSTED", "1.55"),
                                new Progress("B", List.of(), "POSTED", "10000000000000000.01")),
                        false,
                        true,
                        3);
        var now =
                panel(
                        after,
                        List.of(new Progress("B", List.of(), "POSTED", "10000000000000000.03")),
                        false,
                        false,
                        1);
        var diff = compare(before, old, after, now);
        assertEquals("-1.53", diff.getFirst().delta());
        assertNull(diff.get(1).current());
        assertEquals("0.02", diff.get(2).delta());
    }

    @Test
    void ancestorIdentityCannotBeReplacedOrTruncated() {
        var path = List.of(new Department("A", "Sales"), new Department("B", "East"));
        Map<String, Object> leaf = Map.of("pid", "B", "parent", "A");
        assertTrue(matchesPath(path, List.of(Map.of("pid", "A"), leaf)));
        assertFalse(matchesPath(path, List.of(Map.of("pid", "C"), leaf)));
        assertFalse(matchesPath(path, List.of(Map.of("pid", "A", "parent", "C"), leaf)));
        assertFalse(matchesPath(path, List.of(leaf)));
    }
}

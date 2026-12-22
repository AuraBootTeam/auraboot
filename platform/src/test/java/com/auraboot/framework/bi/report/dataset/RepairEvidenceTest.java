package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.util.*;
import org.junit.jupiter.api.Test;

class RepairEvidenceTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test void subtractsBeforeFormattingWithoutBinaryRounding() {
        assertEquals("-0.01", RepairComparison.delta("10000000000000000.01", "10000000000000000"));
        assertEquals("0", RepairComparison.delta("2.000", "2"));
        assertNull(RepairComparison.delta("#DIV/0!", "0"));
        assertNull(RepairComparison.delta(null, "0"));
    }

    @Test void columnCheckHandlesEmptyAndNonAdditiveValues() {
        assertNull(RepairEvidence.reduce("min", List.of()));
        assertNull(RepairEvidence.reduce("avg", List.of()));
        assertEquals(BigDecimal.ZERO, RepairEvidence.reduce("sum", List.of()));
        assertEquals(new BigDecimal("-4"), RepairEvidence.reduce("min", List.of(1, -4)));
        assertEquals(new BigDecimal("2"), RepairEvidence.reduce("max", List.of(-9, 2)));
        assertEquals(new BigDecimal("2"), RepairEvidence.reduce("count", List.of("a", "a")));
    }

    @Test void rejectsWrongGroupEvenIfGrandTotalMatches() throws Exception {
        var check = new RepairEvidence(json, json.readTree(
                """
                {"op":"avg","dataset":"d","id":"m","field":"v"}
                """));
        List<Map<String, Object>> data = List.of(Map.of("k", "A", "v", 3),
                Map.of("k", "B", "v", 9), Map.of("k", "B", "v", 0));
        for (var row : data) {
            check.add("1", "d", false, row);
            check.add("2", "d", false, row);
            check.add("1", "d", true, row);
        }
        check.verify(Map.of("m", new BigDecimal("4")));
        assertThrows(Problem.class, () -> check.verify(Map.of("m", new BigDecimal("3.75"))));
        assertThrows(Problem.class, () -> check.groups("d", List.of("k"), data,
                Map.of(List.of("A"), Map.of("m", BigDecimal.ZERO))));
        check.groups("d", List.of("k"), data, Map.of(List.of("B"), Map.of("m", new BigDecimal("4.5"))));
        assertEquals(1, check.groupsChecked);
    }

    @Test void detectsSourceChangeWithEqualSum() {
        var a = new RepairEvidence(json, null);
        var b = new RepairEvidence(json, null);
        for (int value : List.of(1, 2)) a.add("", "d", false, Map.of("v", value));
        for (int value : List.of(0, 3)) b.add("", "d", false, Map.of("v", value));
        assertNotEquals(a.finish(), b.finish());
    }
}

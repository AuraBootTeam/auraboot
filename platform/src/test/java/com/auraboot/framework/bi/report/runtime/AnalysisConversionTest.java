package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.AnalysisConversion.*;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class AnalysisConversionTest {
    private Tuple row(String k, String v) {
        return new Tuple(List.of(k), Collections.singletonMap("sum", v));
    }

    private Ledger ledger(Tuple... rows) {
        return new Ledger(List.of(rows), Map.of("sum", "10"));
    }

    @Test
    void distinguishOrderFromDataChanges() {
        var a = row("A", "4");
        var b = row("B", "6");
        var original = ledger(a, b);
        assertEquals("MATCH", verdict(original, original));
        assertEquals("ORDER", verdict(original, ledger(b, a)));
        assertEquals("DUPLICATE", verdict(original, ledger(a, a)));
        assertEquals("KEY", verdict(original, ledger(a, row("C", "6"))));
        assertEquals("VALUE", verdict(original, ledger(row("A", "6"), row("B", "4"))));
        assertEquals("COUNT", verdict(original, ledger(a)));
        assertEquals("TOTAL", verdict(original, new Ledger(original.rows(), Map.of("sum", "11"))));
    }

    @Test
    void preservePrecisionAndNull() {
        assertEquals("9007199254740993.01", decimal(new BigDecimal("9007199254740993.010")));
        assertNull(decimal(null));
        assertEquals("VALUE", verdict(ledger(row("A", null)), ledger(row("A", "0"))));
    }

    @Test
    void reviewLocksAndReleaseIsTerminal() {
        assertEquals("PENDING", AnalysisDrafts.next("PRIVATE", "SUBMIT"));
        assertEquals("PRIVATE", AnalysisDrafts.next("PENDING", "WITHDRAW"));
        assertEquals("RETURNED", AnalysisDrafts.next("PENDING", "RETURN"));
        assertEquals("PRIVATE", AnalysisDrafts.next("RETURNED", "SAVE"));
        assertEquals("ACCEPTED", AnalysisDrafts.next("PENDING", "ACCEPT"));
        assertThrows(RunProtocol.Problem.class, () -> AnalysisDrafts.next("PENDING", "SAVE"));
        assertThrows(RunProtocol.Problem.class, () -> AnalysisDrafts.next("PRIVATE", "ACCEPT"));
        assertThrows(RunProtocol.Problem.class, () -> AnalysisDrafts.next("ACCEPTED", "WITHDRAW"));
    }
}

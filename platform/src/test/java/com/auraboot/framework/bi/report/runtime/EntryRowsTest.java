package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.EntryRows.*;
import static com.auraboot.framework.bi.report.runtime.ReportEntries.transition;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class EntryRowsTest {
    private final ObjectMapper json = new ObjectMapper();

    private Form form() throws Exception {
        return describe(
                json.readTree(
                        """
  {"datasets":[{"id":"master","fields":[{"id":"code","type":"string"}]},
    {"id":"detail","fields":[{"id":"ref","type":"string"},{"id":"qty","type":"integer"},{"id":"price","type":"decimal"},{"id":"subtotal","type":"decimal"}]}],
  "fill":{"tables":[{"dataset":"master","single":true,"columns":[{"field":"code","required":true}]},
  {"dataset":"detail","link":{"master":"code","detail":"ref"},"unique":"qty",
   "columns":[{"field":"ref"},{"field":"qty","minimum":1},{"field":"price","initial":"1.25"},
   {"field":"subtotal","formula":{"op":"multiply","left":"price","right":"qty"}}]}]}}
"""));
    }

    private Map<String, List<Row>> input(String qty) {
        return Map.of(
                "master",
                List.of(new Row("m", Map.of("code", "C1"))),
                "detail",
                List.of(new Row("d", Map.of("qty", qty, "ref", "wrong", "subtotal", "999"))));
    }

    @Test
    void replaceUntrustedLinkAndCalculation() throws Exception {
        var row = validate(form(), input("3"), false).get("detail").getFirst();
        assertEquals("C1", row.values().get("ref"));
        assertEquals(new BigDecimal("3.75"), row.values().get("subtotal"));
    }

    @Test
    void draftsCanBeIncompleteButPostingLocatesTheField() throws Exception {
        assertDoesNotThrow(() -> validate(form(), input("0"), true));
        assertEquals(
                "RANGE/2/1/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form(), input("0"), false))
                        .getMessage());
        assertEquals(
                "TYPE/2/1/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form(), input("3.1"), false))
                        .getMessage());
    }

    @Test
    void duplicatesAndZeroDenominatorAreRejected() throws Exception {
        var data = new HashMap<>(input("3"));
        data.put(
                "detail",
                List.of(data.get("detail").getFirst(), new Row("y", Map.of("qty", "3.0"))));
        assertEquals(
                "DUPLICATE/2/2/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form(), data, false))
                        .getMessage());
        var expr = json.readTree("{\"op\":\"divide\",\"left\":\"x\",\"right\":\"y\"}");
        assertThrows(
                RunProtocol.Problem.class, () -> calculate(expr, Map.of("x", 1, "y", 0), "/1/1/1"));
    }

    @Test
    void cannotSkipReviewOrReviseAfterPostingWithoutReopening() {
        assertEquals("PENDING", transition("DRAFT", "SUBMIT", true));
        assertEquals("POSTED", transition("NEW", "SUBMIT", false));
        assertThrows(RunProtocol.Problem.class, () -> transition("PENDING", "POST", true));
        assertThrows(RunProtocol.Problem.class, () -> transition("POSTED", "SUBMIT", true));
    }
}

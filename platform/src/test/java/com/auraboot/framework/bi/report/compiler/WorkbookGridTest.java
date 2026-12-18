package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.io.IOException;

class WorkbookGridTest {
    private ObjectNode sample() throws IOException {
        try (var in = getClass().getResourceAsStream("/report/v2.1/quarterly.cellgrid.json")) {
            return (ObjectNode) JSON.readTree(in);
        }
    }

    private ObjectNode total(ObjectNode d) {
        for (var cell : d.at("/layout/tabs/0/layout/cells"))
            if (cell.at("/content/expr/op").asText().equals("sum")) return (ObjectNode) cell;
        throw new AssertionError();
    }

    @Test
    void schedulesForwardSheetDependenciesWithoutMutatingTheDocument() throws Exception {
        var d = sample();
        var original = d.deepCopy();
        var plan = compile(d);
        assertEquals(47, WorkbookGrid.flatten(d).at("/layout/cells").size());
        assertEquals(
                plan.steps().size(), schedule(plan).stream().mapToInt(s -> s.tasks().size()).sum());
        assertEquals(original, d);
        ((ObjectNode) d.at("/layout/sheet")).put("name", "Orders");
        assertNotEquals(plan.digest(), compile(d).digest());
    }

    @Test
    void rejectsAmbiguousSheetIdentity() throws Exception {
        var d = sample();
        ((ObjectNode) d.at("/layout/sheet")).put("name", "经营汇总");
        assertThrows(Failure.class, () -> compile(d));
        ((ObjectNode) d.at("/layout/sheet")).put("name", "Sales").put("position", 0);
        assertThrows(Failure.class, () -> compile(d));
    }

    @Test
    void rejectsCrossSheetCycles() throws Exception {
        var d = sample();
        var sum = total(d);
        var start = sum.at("/content/expr/over/start");
        for (var cell : d.at("/layout/cells"))
            if (cell.get("id").equals(start.get("cell"))) {
                var content = JSON.createObjectNode().put("kind", "formula");
                content.set(
                        "expr",
                        ((ObjectNode) start.deepCopy()).put("cell", sum.get("id").asText()));
                ((ObjectNode) cell).set("content", content);
                assertThrows(Failure.class, () -> compile(d));
                return;
            }
        fail("Missing referenced cell");
    }

    @Test
    void rejectsRangesSpanningTwoSheets() throws Exception {
        var d = sample();
        ((ObjectNode) total(d).at("/content/expr/over/end"))
                .put("cell", d.at("/layout/tabs/0/layout/cells/0/id").asText());
        assertThrows(Failure.class, () -> compile(d));
    }
}

package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.*;

class ReportInspectionTest {
    private ObjectNode read(String file) throws Exception {
        try (var stream = getClass().getResourceAsStream("/report/v2.1/" + file + ".json")) {
            return (ObjectNode) JSON.readTree(stream);
        }
    }

    @ParameterizedTest
    @ValueSource(
            strings = {"operations.block", "budget.cellgrid", "arrays.cellgrid", "charts.cellgrid"})
    void matchesEveryPlanEdgeAndStageWithoutReturningSpecs(String file) throws Exception {
        var doc = read(file);
        var plan = compile(doc);
        var result = ReportCompilation.preview("root", doc, k -> null);
        assertNull(result.diagnostic());
        var info = result.inspection();
        assertFalse(info.truncated());
        assertTrue(info.bindMicros() >= 0 && info.scheduleMicros() >= 0);
        assertEquals(result.steps(), info.nodes().size());
        assertEquals(schedule(plan).stream().map(s -> s.tasks().size()).toList(), info.widths());
        assertEquals(result.edges(), info.nodes().stream().mapToInt(n -> n.inputs().size()).sum());
        for (int i = 0; i < result.steps(); i++) {
            var step = plan.steps().get(i);
            var node = info.nodes().get(i);
            assertEquals(step.op().name(), node.operation());
            if (step.op() != Op.LAYOUT)
                assertTrue(step.pointer().endsWith("/" + node.sourceIndex()));
            assertEquals(
                    step.inputs(),
                    node.inputs().stream().map(n -> plan.steps().get(n).id()).toList());
            for (int input : node.inputs()) {
                assertTrue(input < i);
                assertTrue(info.nodes().get(input).stage() < node.stage());
            }
            var wire = JSON.valueToTree(node);
            assertEquals(4, wire.size());
            assertFalse(wire.has("spec") || wire.has("id") || wire.has("pointer"));
        }
    }

    @Test
    void limitsRetainStageTotalsButNeverPartialEdges() throws Exception {
        var plan = compile(read("budget.cellgrid"));
        var stages = schedule(plan);
        var info = ReportCompilation.inspect(plan, stages, 32769, 0, 0);
        assertTrue(info.truncated());
        assertTrue(info.nodes().isEmpty());
        assertEquals(stages.size(), info.widths().size());
        assertTrue(
                ReportCompilation.inspect(
                                new Plan(
                                        "",
                                        "",
                                        "",
                                        "",
                                        Collections.nCopies(4097, plan.steps().getFirst())),
                                stages,
                                0,
                                0,
                                0)
                        .truncated());
    }

    @Test
    void ruleOnAnotherSheetIsNotReportedAgainstTheActiveOne() throws Exception {
        var doc = read("arrays.cellgrid");
        var cell = (ObjectNode) doc.at("/layout/tabs/0/layout/cells/0");
        cell.putArray("rules")
                .addObject()
                .put("op", "always")
                .put("visual", "bar")
                .put("minimum", "4")
                .put("maximum", "2");
        var result = ReportCompilation.preview("root", doc, k -> null);
        assertEquals("RULE_DOMAIN", result.diagnostic().code());
        assertEquals("/layout/tabs/0/layout/cells/0/rules/0", result.diagnostic().pointer());
        assertEquals(cell.path("id").asText(), result.sourceId());
        assertNull(result.inspection());
    }
}

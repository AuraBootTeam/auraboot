package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

class PanelContractTest {
    private ObjectNode sample() throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/interactive.cellgrid.json")) {
            var d = (ObjectNode) JSON.readTree(in);
            d.putArray("parameters")
                    .addObject()
                    .put("id", "inputA")
                    .put("input", "user")
                    .put("required", false)
                    .put("kind", "number")
                    .put("label", "金额");
            var panel = d.putObject("panel").put("columns", 2);
            panel.putArray("controls")
                    .addObject()
                    .put("parameter", "inputA")
                    .put("widget", "slider")
                    .put("span", 2);
            panel.putArray("rules")
                    .addObject()
                    .put("event", "change")
                    .put("source", "inputA")
                    .set("conditions", JSON.createArrayNode());
            ((ObjectNode) panel.at("/rules/0"))
                    .putArray("actions")
                    .addObject()
                    .put("kind", "refresh");
            return d;
        }
    }

    @Test
    void validatesRangesAndWidths() throws Exception {
        var d = sample();
        compile(d);
        var c = (ObjectNode) d.at("/panel/controls/0");
        c.put("minimum", "100");
        reject(d, "PANEL_RANGE");
        c.put("minimum", "1").put("step", "0");
        reject(d, "PANEL_RANGE");
        c.put("step", "1").put("span", 3);
        reject(d, "PANEL_WIDTH");
    }

    @Test
    void bindsSourcesAndTargets() throws Exception {
        var d = sample();
        var r = (ObjectNode) d.at("/panel/rules/0");
        r.put("event", "pick").put("source", "removedCell");
        reject(d, "PANEL_SOURCE");
        r.put("source", d.at("/layout/cells/0/id").asText());
        compile(d);
        var a = (ObjectNode) r.at("/actions/0");
        a.put("kind", "set").put("parameter", "unknown");
        reject(d, "PANEL_TARGET");
        a.put("parameter", "inputA");
        reject(d, "PANEL_ASSIGNMENT");
        a.putObject("value").put("fromKind", "parameter").put("parameter", "unknown");
        reject(d, "PANEL_PARAMETER");
    }

    @Test
    void rejectsRouteAndDuplicateControls() throws Exception {
        var d = sample();
        ((ObjectNode) d.at("/parameters/0")).put("input", "route");
        reject(d, "PANEL_CONTROL");
        var other = sample();
        ((ObjectNode) other.path("panel"))
                .withArray("controls")
                .add(other.at("/panel/controls/0").deepCopy());
        reject(other, "PANEL_CONTROL");
    }

    @Test
    void stageChecksOverlapBoundsAndMissingTiles() throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/charts.block.json")) {
            var d = (ObjectNode) JSON.readTree(in);
            var items =
                    d.putObject("stage")
                            .put("seconds", 5)
                            .put("effect", "fade")
                            .put("theme", "night")
                            .putArray("items");
            int i = 0;
            for (var chart : d.path("charts"))
                items.addObject()
                        .put("id", chart.path("id").asText())
                        .put("x", 8 * i++)
                        .put("y", 0)
                        .put("w", 8)
                        .put("h", 8)
                        .put("page", 1);
            compile(d);
            var second = (ObjectNode) items.get(1);
            second.put("x", 1);
            reject(d, "STAGE_OVERLAP");
            second.put("page", 2);
            compile(d);
            second.put("x", 18);
            reject(d, "STAGE_BOUNDS");
            items.remove(1);
            reject(d, "STAGE_INCOMPLETE");
        }
    }

    @Test
    void locatesEachNestedField() throws Exception {
        var d = sample();
        var rule = (ObjectNode) d.at("/panel/rules/0");
        var actions = rule.withArray("actions");
        var second = actions.addObject().put("kind", "set").put("parameter", "lost");
        var value = second.putObject("value").put("fromKind", "parameter").put("parameter", "lost");
        assertPointer(d, "PANEL_TARGET", "actions/1/parameter");
        second.put("parameter", "inputA");
        assertPointer(d, "PANEL_PARAMETER", "actions/1/value/parameter");
        value.put("parameter", "inputA").put("transform", "multiply").put("operand", "-");
        assertPointer(d, "PANEL_NUMBER", "actions/1/value/operand");
        value.put("operand", "2");
        var condition = rule.withArray("conditions").addObject().put("op", "gt");
        condition.putObject("left").put("fromKind", "event");
        condition
                .putObject("right")
                .put("fromKind", "literal")
                .put("text", "1")
                .put("transform", "add")
                .put("operand", "bad");
        assertPointer(d, "PANEL_NUMBER", "conditions/0/right/operand");
    }

    private void assertPointer(ObjectNode d, String code, String field) {
        var error = assertThrows(Failure.class, () -> compile(d)).error;
        assertEquals(code, error.code());
        assertEquals("/panel/rules/0/" + field, error.pointer());
    }

    private void reject(ObjectNode d, String code) {
        assertEquals(code, assertThrows(Failure.class, () -> compile(d)).getMessage());
    }

    @Test
    void rejectsCycleAcrossCandidateAndDefaultEdges() throws Exception {
        var a =
                JSON.createObjectNode()
                        .put("input", "user")
                        .put("kind", "text")
                        .put("id", "a")
                        .put("defaultFrom", "b");
        var b = JSON.createObjectNode().put("input", "user").put("kind", "text").put("id", "b");
        assertThrows(
                Failure.class,
                () ->
                        ParameterBindings.order(
                                java.util.Map.of("a", a, "b", b), java.util.Map.of("b", "a")));
        a.remove("defaultFrom");
        assertEquals(
                "a",
                ParameterBindings.order(
                                java.util.Map.of("a", a, "b", b), java.util.Map.of("b", "a"))
                        .getFirst()
                        .get("id")
                        .asText());
    }
}

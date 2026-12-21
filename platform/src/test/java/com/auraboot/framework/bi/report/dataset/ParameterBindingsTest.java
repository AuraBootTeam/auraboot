package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ParameterBindings;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.*;

class ParameterBindingsTest {
    private final JsonNodeFactory json = JsonNodeFactory.instance;

    private ObjectNode param(String id, String kind) {
        return json.objectNode().put("id", id).put("kind", kind).put("input", "user");
    }

    @Test
    void forwardReferencesAndLockedDates() {
        var basis = param("basis", "date");
        var period = param("period", "dateRange").put("defaultFrom", "basis");
        period.putObject("period")
                .put("anchor", "2025-03-31")
                .put("firstMonth", 3)
                .put("unit", "fiscalYear")
                .put("formula", "EDATE(ANCHOR,-1)");
        period.putObject("readOnlyWhen").put("source", "basis").put("op", "present");
        var definitions = json.arrayNode().add(period).add(basis);
        var supplied = new HashMap<String, JsonNode>();
        supplied.put("basis", json.textNode("2024-03-31"));
        assertEquals(
                Map.of("start", LocalDate.of(2023, 3, 1), "end", LocalDate.of(2024, 2, 29)),
                DatasetValues.parameters(definitions, supplied).get("period"));
        supplied.put(
                "period", json.objectNode().put("start", "2024-03-01").put("end", "2025-02-28"));
        assertThrows(
                BusinessException.class, () -> DatasetValues.parameters(definitions, supplied));
        supplied.remove("basis");
        assertTrue(DatasetValues.parameters(definitions, supplied).containsKey("period"));
    }

    @Test
    void conditionalRequiredAndDefaultChain() {
        var name = param("name", "text");
        var copy = param("copy", "text").put("defaultFrom", "name");
        var reason = param("reason", "text");
        reason.putObject("requiredWhen")
                .put("source", "copy")
                .put("op", "eq")
                .put("value", "audit");
        var definitions = json.arrayNode().add(reason).add(copy).add(name);
        var args = new HashMap<String, JsonNode>();
        args.put("name", json.textNode("audit"));
        assertThrows(BusinessException.class, () -> DatasetValues.parameters(definitions, args));
        args.put("reason", json.textNode(""));
        assertThrows(BusinessException.class, () -> DatasetValues.parameters(definitions, args));
        args.put("reason", json.textNode("ok"));
        assertEquals("audit", DatasetValues.parameters(definitions, args).get("copy"));
        args.put("copy", json.textNode("draft"));
        args.remove("reason");
        assertEquals("draft", DatasetValues.parameters(definitions, args).get("copy"));
    }

    @Test
    void invalidGraphs() {
        var a = param("a", "text").put("defaultFrom", "b");
        var b = param("b", "text");
        var defs = json.arrayNode().add(a).add(b);
        b.putObject("visibleWhen").put("source", "a").put("op", "empty");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
        b.remove("visibleWhen");
        b.put("input", "route");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
        b.put("input", "user").put("kind", "number");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
        b.put("kind", "text");
        a.put("readOnly", true);
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
    }

    @Test
    void conditionalGroupsCheckAllSourcesAndExactDecimals() {
        var amount = param("amount", "number");
        var areas = param("areas", "text").put("multiple", true);
        var note = param("note", "text");
        var flag = param("flag", "text");
        var terms = note.putObject("requiredWhen").put("match", "all").putArray("terms");
        terms.addObject()
                .put("source", "amount")
                .put("op", "gt")
                .put("value", "9007199254740992.01");
        var any = terms.addObject().put("match", "any").putArray("terms");
        any.addObject().put("source", "areas").put("op", "contains").put("value", "East");
        any.addObject().put("source", "flag").put("op", "eq").put("value", "urgent");
        var definitions = json.arrayNode().add(note).add(amount).add(areas).add(flag);
        var args = new HashMap<String, JsonNode>();
        args.put("amount", json.textNode("9007199254740992.02"));
        args.put("areas", json.arrayNode().add("NorthEast"));
        assertFalse(DatasetValues.parameters(definitions, args).containsKey("note"));
        args.put("areas", json.arrayNode().add("East"));
        assertThrows(BusinessException.class, () -> DatasetValues.parameters(definitions, args));
        args.put("amount", json.textNode("9007199254740992.010"));
        assertFalse(DatasetValues.parameters(definitions, args).containsKey("note"));
        args.remove("areas");
        args.put("amount", json.textNode("9007199254740992.011"));
        args.put("flag", json.textNode("urgent"));
        assertThrows(BusinessException.class, () -> DatasetValues.parameters(definitions, args));
        flag.put("defaultFrom", "note");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(definitions));
    }

    @Test
    void rejectsInvalidConditionsEvenOnShortCircuitedBranches() {
        var target = param("target", "text");
        var amount = param("amount", "number");
        var defs = json.arrayNode().add(target).add(amount);
        var terms = target.putObject("visibleWhen").put("match", "any").putArray("terms");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
        terms.addObject().put("source", "amount").put("op", "empty");
        var rule = terms.addObject().put("source", "amount").put("op", "gt").put("value", "1e20");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
        rule.put("op", "contains").put("value", "5");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
    }

    @Test
    void formulaGraphEvaluatesLazyBranchesAndValidatesAfterResolution() {
        var amount = param("amount", "number").put("default", "100.5");
        var tax =
                param("tax", "number")
                        .put(
                                "defaultFormula",
                                "IFGT($amount,0,ROUND(MUL($amount,0.13),2),DIV(1,0))");
        tax.putObject("validWhen").put("source", "tax").put("op", "le").put("compareTo", "cap");
        tax.putObject("disabledWhen").put("source", "amount").put("op", "present");
        var defs =
                json.arrayNode()
                        .add(tax)
                        .add(amount)
                        .add(param("cap", "number").put("default", "14"));
        assertEquals("13.07", DatasetValues.parameters(defs, Map.of()).get("tax").toString());
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("tax", json.textNode("0"))));
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("cap", json.textNode("12"))));
        assertThrows(
                ReportCompiler.Failure.class,
                () -> DatasetValues.parameters(defs, Map.of("amount", json.textNode("0"))));
        for (String expression :
                List.of(
                        "IFGT(1,0,1,$tax)",
                        "ADD($unknown,0)",
                        "DIV(1,0)",
                        "ROUND(1,19)",
                        "ADD(1,2) tail",
                        "MUL(0.000000000000000001,0.1)")) {
            tax.put("defaultFormula", expression);
            assertThrows(
                    ReportCompiler.Failure.class,
                    () -> DatasetValues.parameters(defs, Map.of()),
                    expression);
        }
    }

    @Test
    void negativeGroupsClearInputsAndRejectOverDepth() {
        var flag = param("flag", "text").put("default", "off");
        var note = param("note", "text").put("default", "memo").put("required", true);
        var group = note.putObject("clearWhen").put("match", "none");
        for (int i = 1; i < 6; i++) group = group.putArray("terms").addObject().put("match", "all");
        group.putArray("terms")
                .addObject()
                .put("source", "flag")
                .put("op", "eq")
                .put("value", "on");
        var defs = json.arrayNode().add(note).add(flag);
        assertFalse(DatasetValues.parameters(defs, Map.of()).containsKey("note"));
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("note", json.textNode("forged"))));
        assertEquals(
                "memo",
                DatasetValues.parameters(defs, Map.of("flag", json.textNode("on"))).get("note"));
        group.putArray("terms")
                .addObject()
                .put("match", "any")
                .putArray("terms")
                .addObject()
                .put("source", "flag")
                .put("op", "present");
        assertThrows(ReportCompiler.Failure.class, () -> ParameterBindings.order(defs));
    }

    @Test
    void retailWeek53AndRelativePeriodHaveIdenticalBoundaries() {
        var period = param("period", "dateRange");
        var spec =
                period.putObject("period")
                        .put("unit", "fiscal445")
                        .put("firstMonth", 1)
                        .put("anchor", "2024-01-05")
                        .put("offset", -1);
        var defs = json.arrayNode().add(period);
        var range =
                Map.of(
                        "start",
                        LocalDate.parse("2023-11-20"),
                        "end",
                        LocalDate.parse("2023-12-31"));
        assertEquals(range, DatasetValues.parameters(defs, Map.of()).get("period"));
        spec.put("offset", 0).put("anchor", "2023-12-31");
        assertEquals(range, DatasetValues.parameters(defs, Map.of()).get("period"));
        var wrong = json.objectNode().put("start", "2023-11-20").put("end", "2023-12-24");
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("period", wrong)));
    }

    @Test
    void readOnlyFormulaUsesCanonicalDecimalAndEmptyOptionalValidationIsSkipped() {
        var base = param("base", "number").put("default", "21.00");
        var doubled =
                param("total", "number")
                        .put("defaultFormula", "MUL($base,2)")
                        .put("readOnly", true);
        var list = param("list", "text").put("multiple", true);
        list.putObject("validWhen")
                .put("source", "list")
                .put("op", "contains")
                .put("value", "East");
        var defs = json.arrayNode().add(doubled).add(list).add(base);
        assertEquals(
                "42",
                DatasetValues.parameters(defs, Map.of("list", json.arrayNode()))
                        .get("total")
                        .toString());
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("total", json.textNode("1"))));
    }
}

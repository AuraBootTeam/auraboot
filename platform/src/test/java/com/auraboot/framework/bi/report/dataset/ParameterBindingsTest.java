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
}

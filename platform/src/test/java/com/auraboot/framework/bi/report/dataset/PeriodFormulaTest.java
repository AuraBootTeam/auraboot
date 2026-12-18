package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.compiler.ReportPeriods;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.util.Map;

class PeriodFormulaTest {
    private ObjectNode definition(String formula) {
        var d =
                JsonNodeFactory.instance
                        .objectNode()
                        .put("kind", "dateRange")
                        .put("id", "period")
                        .put("readOnly", true)
                        .put("required", true);
        d.putObject("period")
                .put("unit", "day")
                .put("anchor", "2024-03-31")
                .put("firstMonth", 3)
                .put("formula", formula);
        return d;
    }

    @Test
    void dates() {
        for (var example :
                Map.of(
                                "EDATE(ANCHOR,-1)",
                                "2024-02-29",
                                "EOMONTH(ANCHOR, -13)",
                                "2023-02-28",
                                "FYEND( ADDDAYS(ANCHOR,-31) )",
                                "2024-02-29",
                                "FYSTART(ANCHOR)",
                                "2024-03-01",
                                "ADDDAYS(EOMONTH(ANCHOR,-1), 1)",
                                "2024-03-01")
                        .entrySet())
            assertEquals(
                    example.getValue(),
                    ReportPeriods.preset(definition(example.getKey())).path("start").asText());
    }

    @Test
    void lockedFiscalPeriod() {
        var d = definition("EOMONTH(ANCHOR,-1)");
        d.withObject("/period")
                .put("unit", "fiscalQuarter")
                .put("firstMonth", 11)
                .put("offset", -1);
        var defs = JsonNodeFactory.instance.arrayNode().add(d);
        var expected = ReportPeriods.preset(d);
        assertEquals("2023-11-01", expected.get("start").asText());
        assertEquals("2024-01-31", expected.get("end").asText());
        assertEquals(
                DatasetValues.parameters(defs, Map.of()),
                DatasetValues.parameters(defs, Map.of("period", expected)));
        assertThrows(
                BusinessException.class,
                () ->
                        DatasetValues.parameters(
                                defs,
                                Map.of(
                                        "period",
                                        ((ObjectNode) expected)
                                                .deepCopy()
                                                .put("end", "2024-02-01"))));
    }

    @Test
    void invalid() {
        for (var expr :
                new String[] {
                    "ANCHOR+1",
                    "ANCHOR\n",
                    "EDATE(ANCHOR,10000)",
                    "TODAY()",
                    "FYEND(ANCHOR,0)",
                    "FYSTART(".repeat(9) + "ANCHOR" + ")".repeat(9),
                    " ".repeat(257) + "ANCHOR",
                    "ADDDAYS(ANCHOR,1.5)"
                })
            assertThrows(
                    ReportCompiler.Failure.class,
                    () -> ReportPeriods.preset(definition(expr)),
                    expr);
    }
}

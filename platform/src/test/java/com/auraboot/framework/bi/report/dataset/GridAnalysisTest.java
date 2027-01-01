package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class GridAnalysisTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final JsonNode ds =
            mapper.valueToTree(
                    Map.of(
                            "fields",
                            List.of("region", "team", "sales", "private").stream()
                                    .map(f -> Map.of("id", f, "label", f))
                                    .toList()));
    private final ObjectNode spec =
            mapper.valueToTree(
                    Map.of(
                            "levels",
                            List.of("region", "team"),
                            "amount",
                            "sales",
                            "details",
                            List.of("team", "sales")));

    private GridAnalysis query(List<String> path, String min, String max, int page) {
        return new GridAnalysis(ds, spec, new GridAnalysis.Query(0, path, min, max, true, page));
    }

    private Map<String, Object> row(String region, String team, String value) {
        return Map.of(
                "region",
                region,
                "team",
                team,
                "sales",
                new BigDecimal(value),
                "private",
                "hidden");
    }

    @Test
    void exportIsBoundedAndUsesTheSameAuthorizedProjectionAcrossPages() {
        var query = new GridAnalysis.Query(0, List.of("East"), "1", "2", true, 0);
        var all = new GridAnalysis(ds, spec, query, true);
        var first = new GridAnalysis(ds, spec, query);
        for (var q : List.of(all, first)) {
            for (int i = 0; i < 30; i++) q.accept(row("East", "Direct", "2"));
            q.accept(row("West", "Direct", "2"));
            q.accept(row("East", "Direct", "3"));
        }
        assertEquals(25, first.result().rows().size());
        var data = all.result();
        assertEquals(30, data.rows().size());
        assertEquals("60", data.total());
        assertEquals(List.of("Direct", "2"), data.rows().getLast());
        assertThrows(BusinessException.class, () -> new GridAnalysis(ds, spec,
                new GridAnalysis.Query(0, List.of(), "", "", false, 0), true));
        assertThrows(BusinessException.class, () -> {
            for (int i = 0; i < 10000; i++) all.accept(row("East", "Direct", "2"));
        });
    }

    @Test
    void cascadeAndProjection() {
        var q = query(List.of("East"), "0.10", "500", 0);
        q.accept(row("East", "Retail", "0.1"));
        q.accept(row("East", "Direct", "0.2"));
        q.accept(row("West", "Other", "450"));
        q.accept(row("East", "Large", "600"));
        var result = q.result();
        assertEquals("0.3", result.total());
        assertEquals(List.of("450.3"), result.ancestors());
        assertEquals(
                List.of(List.of("East", "West"), List.of("Direct", "Retail")), result.options());
        assertEquals(List.of(List.of("Retail", "0.1"), List.of("Direct", "0.2")), result.rows());
        assertEquals(2, result.groups().size());
        assertFalse(result.toString().contains("hidden"));
    }

    @Test
    void paginatesOnlyAuthorizedColumns() {
        var q = query(List.of(), null, null, 1);
        for (int i = 1; i <= 26; i++) q.accept(row("A", "B", Integer.toString(i)));
        var result = q.result();
        assertEquals(26, result.count());
        assertEquals(List.of(List.of("B", "26")), result.rows());
        assertEquals("351", result.total());
    }

    @Test
    void rejectsMalformedOrUnreachableInputs() {
        assertThrows(BusinessException.class, () -> query(List.of(), "11", "9", 0));
        assertThrows(BusinessException.class, () -> query(List.of(), "1e10", null, 0));
        assertThrows(BusinessException.class, () -> query(List.of("A", "B", "C"), null, null, 0));
        assertThrows(BusinessException.class, () -> query(List.of("A"), null, null, 0).result());
        spec.putArray("details");
        assertThrows(BusinessException.class, () -> query(List.of(), null, null, 0));
    }

    @Test
    void enforcesCardinalityBudget() {
        var q = query(List.of(), null, null, 0);
        for (int i = 0; i < 1000; i++) q.accept(row("A", Integer.toString(i), "1"));
        assertThrows(BusinessException.class, () -> q.accept(row("A", "extra", "1")));
    }

    @Test
    void rejectsBadBindings() throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/arrays.cellgrid.json")) {
            var doc = mapper.readTree(in);
            var a = ((ObjectNode) doc.path("layout")).putObject("analysis");
            a.putArray("levels").add("e2et_order_remark");
            a.putArray("details").add("e2et_order_amount");
            ReportCompiler.compile(doc);
            a.put("amount", "e2et_order_remark");
            assertThrows(ReportCompiler.Failure.class, () -> ReportCompiler.compile(doc));
            a.remove("amount");
            a.put("trigger", doc.at("/layout/cells/0/id").asText());
            assertThrows(ReportCompiler.Failure.class, () -> ReportCompiler.compile(doc));
            a.remove("trigger");
            a.putArray("details").add("forbidden");
            assertThrows(ReportCompiler.Failure.class, () -> ReportCompiler.compile(doc));
        }
    }
}

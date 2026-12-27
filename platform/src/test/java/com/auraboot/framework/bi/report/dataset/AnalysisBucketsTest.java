package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class AnalysisBucketsTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void recomputesTailFromFilteredDetailAndPreservesTheSource() throws Exception {
        var doc =
                (ObjectNode)
                        JSON.readTree(
                                getClass().getResourceAsStream("/report/v2.1/panel.block.json"));
        ((ObjectNode) doc.at("/measures/0")).put("op", "avg");
        var compiled = ReportCompiler.compile(doc);
        var settings =
                JSON.readTree(
                        """
                {"analysisOrder":{"axes":["e2et_order_remark"],"measure":"actual","direction":"desc","top":1,"remainder":"Other"},
                 "analysisBuckets":[{"field":"e2et_order_remark","members":["A","B","C","D"]},
                                    {"field":"e2et_order_remark","members":["A","B"],"label":"AB"}]}
                """);
        var buckets = new AnalysisBuckets(settings);
        var facts = new BlockFacts(compiled, Map.of());
        var values = List.of(90, 110, 40, 10, 10, 1000);
        var names = List.of("A", "B", "C", "D", "D", "Excluded");
        for (int n = 0; n < values.size(); n++) {
            var original =
                    Map.<String, Object>of(
                            "e2et_order_remark", names.get(n), "e2et_order_amount", values.get(n));
            buckets.add(original);
            assertEquals(names.get(n), original.get("e2et_order_remark"));
        }
        var result = buckets.finish(new DatasetReducer(compiled, 100), "main");
        assertEquals(5, result.size());
        for (var row : result) facts.add("main", row);
        var order = AnalysisOrder.from(settings);
        var groups = facts.groups("main", order.axes());
        assertEquals(0, new BigDecimal("100").compareTo(groups.get(List.of("AB")).get("actual")));
        assertEquals(0, new BigDecimal("20").compareTo(groups.get(List.of("Other")).get("actual")));
        assertEquals(
                List.of(List.of("AB"), List.of("Other")), order.select(groups.keySet(), groups));
    }

    @Test
    void rejectsAmbiguousGroupsAndReservedLabels() throws Exception {
        var root =
                JSON.readTree(
                        """
                {"analysisBuckets":[{"field":"area","members":["E"],"label":"East"},
                                    {"field":"area","members":["E"],"label":"West"}]}
                """);
        assertThrows(BusinessException.class, () -> new AnalysisBuckets(root));
        var buckets =
                new AnalysisBuckets(
                        JSON.readTree(
                                """
                {"analysisBuckets":[{"field":"area","members":["E"],"label":"East"}]}
                """));
        assertThrows(BusinessException.class, () -> buckets.add(Map.of("area", "East")));
    }
}

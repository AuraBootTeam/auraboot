package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.util.*;
import org.junit.jupiter.api.Test;

class AnalysisContractTest {
    @Test
    void draftAndExecutionAgreeWithSharedExamples() throws Exception {
        var json = new ObjectMapper();
        try (var input = getClass().getResourceAsStream("/report/v2.1/analysis-contract.json")) {
            var fixture = json.readTree(input);
            var axes = DatasetValues.names(fixture.path("axes"), null);
            var values = new LinkedHashMap<List<Object>, Map<String, BigDecimal>>();
            for (var v : fixture.path("values")) {
                values.put(List.of(values.size(), "open"),
                        v.isNull() ? Map.of() : Map.of("sales", v.decimalValue()));
            }
            for (var row : fixture.path("ranking")) {
                var top = row.path("top").intValue();
                var sort = row.path("sort").asText();
                var root = json.createObjectNode();
                if (row.hasNonNull("order")) root.set("analysisOrder", row.get("order"));
                assertEquals(!row.path("invalid").asBoolean(),
                        AnalysisOrder.matches(root, axes, sort, top, "sales"), row.toString());
                if (row.path("invalid").asBoolean()) continue;
                var keys = new ArrayList<>(values.keySet());
                if (root.has("analysisOrder")) {
                    assertFalse(AnalysisOrder.matches(root, axes.reversed(), sort, top, "sales"));
                    assertFalse(AnalysisOrder.matches(root, axes, sort, top, "cost"));
                    keys = new ArrayList<>(AnalysisOrder.from(root).select(keys, values));
                }
                assertEquals(row.path("indices"), json.valueToTree(keys.stream().map(List::getFirst).toList()));
                assertEquals(5, values.size());
            }
        }
    }
}

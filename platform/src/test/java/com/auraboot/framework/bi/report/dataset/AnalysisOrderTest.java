package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class AnalysisOrderTest {
    @Test
    void stableTiesNullsLastAndNoMutation() {
        var a = List.<Object>of("South", 1);
        var b = List.<Object>of("North", 2);
        var c = List.<Object>of("North", 3);
        var d = List.<Object>of("East", 4);
        var keys = List.of(a, b, c, d);
        var values = Map.of(a, Map.of("avg", BigDecimal.TEN),
                b, Map.<String, BigDecimal>of(), c, Map.of("avg", new BigDecimal("10.0")),
                d, Map.of("avg", new BigDecimal("10.00001")));
        var axes = List.of("region", "month");
        assertEquals(List.of(d, a), new AnalysisOrder(axes, "avg", false, 2).select(keys, values));
        assertEquals(List.of(a, c, d, b), new AnalysisOrder(axes, "avg", true, 0).select(keys, values));
        assertEquals(4, values.size());
    }

    @Test
    void rejectsDesignerFeaturesAndUnpinnedSourceKinds() throws Exception {
        var doc = new ObjectMapper().readTree("""
                {"datasets":[{"source":{"kind":"model"}}],
                 "layout":{"kind":"block","blocks":[{"kind":"groupedTable","groups":[{"field":"region"}]}]},
                 "measures":[{"kind":"countRows"}]}
                """);
        assertDoesNotThrow(() -> BlockFacts.requireExploration(doc));
        for (String key : List.of("fill", "panel", "charts", "execution", "readerView")) {
            var copy = (com.fasterxml.jackson.databind.node.ObjectNode) doc.deepCopy();
            copy.putObject(key);
            assertThrows(BusinessException.class, () -> BlockFacts.requireExploration(copy));
        }
        ((com.fasterxml.jackson.databind.node.ObjectNode) doc.at("/datasets/0/source")).put("kind", "namedQuery");
        assertThrows(BusinessException.class, () -> BlockFacts.requireExploration(doc));
    }
}

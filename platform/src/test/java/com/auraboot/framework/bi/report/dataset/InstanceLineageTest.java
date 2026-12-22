package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.ResultLineage;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.List;

class InstanceLineageTest {
    private final PaperLayout.Plan paper = new PaperLayout.Plan(
            210, 297, 10, 10, 10, 10, 0, 0, 1, 0, "digest", List.of(), null, null);

    @Test
    void isolatesNestedInstancesAndDropsRawCoordinates() throws Exception {
        var trace = new InstanceLineage();
        for (int i = 1; i <= 2; i++) {
            int host = trace.begin(-1, "table", List.of(i), i, 1);
            trace.begin(host, "value", List.of("private-key"), 1, 1);
            trace.begin(host, "total", List.of(), 1, 1);
            trace.read("value", List.of("private-key"));
            trace.read("value", List.of("private-key"));
            trace.condition(host, "total", List.of());
            trace.read("total", List.of());
        }
        var sealed = trace.freeze(paper);
        assertFalse(sealed.truncated());
        assertEquals(List.of(1), sealed.instances().get(2).reads());
        assertEquals(List.of(4), sealed.instances().get(5).reads());
        assertEquals(List.of(5), sealed.instances().get(5).conditions());
        assertFalse(new ObjectMapper().writeValueAsString(sealed).contains("private-key"));
        assertNull(new ResultLineage.LineageGraph(1, 1, false, List.of(), null)
                .sealed(sealed).instances());
    }

    @Test
    void boundsFanInAndMarksTruncatedEdges() {
        var trace = new InstanceLineage();
        for (int i = 0; i < 130; i++) trace.begin(-1, "sales", List.of(i), i+1, 1);
        trace.begin(-1, "sum", List.of(), 1, 1);
        for (int i = 0; i < 130; i++) trace.read("sales", List.of(i));
        var result = trace.freeze(paper);
        assertTrue(result.truncated());
        assertTrue(result.instances().getLast().truncated());
        assertEquals(128, result.instances().getLast().reads().size());
    }

    @Test
    void resolvesLateParentAndDoesNotAttributeOverflowToLastRetainedCell() {
        var trace = new InstanceLineage(2);
        trace.begin(-1, "child", List.of(1), 1, 1);
        trace.parent("group", List.of(1));
        trace.begin(-1, "group", List.of(1), 1, 1);
        trace.begin(-1, "other", List.of(2), 2, 1);
        trace.read("child", List.of(1));
        var result = trace.freeze(paper);
        assertTrue(result.truncated());
        assertEquals(2, result.instances().size());
        assertEquals(List.of(1), result.instances().getFirst().parents());
        assertTrue(result.instances().getLast().reads().isEmpty());
    }
}

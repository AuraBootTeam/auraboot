package com.auraboot.framework.bi.report.dataset;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static com.auraboot.framework.bi.report.dataset.QualityPolicy.*;

class ReportAuditTest {
    @Test void scopedCountersDoNotEscapeFailedTrials() {
        assertNull(ReportAudit.start(List.of("key")));
        var audit = new ReportAudit(true);
        assertThrows(IllegalStateException.class, () -> audit.collect(() -> {
            var s = ReportAudit.start(List.of("key"));
            s.accept(Map.of("key", 1, "label", " "));
            s.accept(Map.of("key", 1, "label", "value"));
            assertEquals(2, s.rows);
            assertEquals(1, s.repeated);
            assertEquals(1, s.missing);
            new ReportAudit(false).collect(() -> {
                ReportAudit.start(List.of("key"));
                assertNull(ReportAudit.planning());
                return true;
            });
            assertSame(s, ReportAudit.planning());
            assertNull(ReportAudit.planning());
            throw new IllegalStateException();
        }));
        assertFalse(ReportAudit.active());
        assertNull(ReportAudit.start(List.of("key")));
    }

    @Test void plansAreBoundedAndRedacted() throws Exception {
        var json = new ObjectMapper();
        var root = json.readTree("""
            {"Node Type":"Sort","Total Cost":22,"Plan Rows":4,"Filter":"private",
             "Plans":[{"Node Type":"private","Relation Name":"private"}]}
            """);
        var ops = new ArrayList<ReportAudit.Operator>();
        ReportPlanInterceptor.summarize(root, 0, ops);
        assertEquals(List.of(new ReportAudit.Operator("Sort",0,4,22),
                new ReportAudit.Operator("Other",1,0,0)), ops);
        for (int i=0; i<100; i++) ReportPlanInterceptor.summarize(root,0,ops);
        assertEquals(64,ops.size());
    }

    @Test void thresholdsRespectModeAndDoNotInterpretAbsentPlansAsZeroCost() {
        var reads = List.of(new ReportAudit.Read("Sales", 1, false, "model", 2000,
                3, 1, 1, 500, List.of(), true));
        var policy = new Policy(0, List.of(
                new Rule("required","cellGrid",Metric.MISSING,Comparison.ABOVE,0,95,true),
                new Rule("cheap","all",Metric.COST,Comparison.BELOW,10,1,false),
                new Rule("minimum","all",Metric.ROWS,Comparison.BELOW,3,1,true)));
        var block = ReportAudit.assess("block", reads, policy.rules());
        assertEquals(79, block.score());
        assertFalse(block.blocked());
        var grid = ReportAudit.assess("cellGrid", reads, policy.rules());
        assertEquals(0, grid.score());
        assertTrue(grid.blocked());
        assertEquals("required", grid.issues().getLast().rule());
    }

    @Test void performanceIsAdvisoryAndRulesAreBounded() {
        for (var metric : List.of(Metric.COST, Metric.MILLIS))
            assertThrows(IllegalArgumentException.class, () -> new Policy(0,List.of(
                    new Rule("speed","all",metric,Comparison.ABOVE,1,1,true))));
        assertThrows(IllegalArgumentException.class, () -> new Policy(0,Collections.nCopies(21,
                new Rule("count","all",Metric.ROWS,Comparison.ABOVE,1,1,true))));
    }
}

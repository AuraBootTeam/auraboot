package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.JSON;
import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.behavior.service.AnalyticsQueryFingerprint;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import org.junit.jupiter.api.Test;

class AnalysisBindingTest {
    @Test
    void preservesMetricIdentityAndRejectsAmbiguousOrChangedProjection() throws Exception {
        var ds = (ObjectNode) JSON.readTree("""
                {"source":{"kind":"analysis","query":{"modelCode":"orders","type":"aggregate",
                 "dimensions":["region"],"metrics":[{"field":"amount","aggregation":"avg"}],"limit":10}},
                 "grain":["position"],"fields":[{"id":"position","type":"integer"},
                 {"id":"value1","type":"string"},{"id":"value2","type":"decimal"}]}
                """);
        var q = (ObjectNode) ds.at("/source/query");
        assertEquals(List.of("region", "amount_avg"), AnalysisBinding.columns(q, "/"));
        AnalysisBinding.validate(ds, "/");
        var metric = (ObjectNode) q.at("/metrics/0");
        metric.put("alias", "Region");
        assertThrows(ReportCompiler.Failure.class, () -> AnalysisBinding.validate(ds, "/"));
        metric.put("alias", "revenue");
        q.put("semanticModelCode", "sales");
        assertThrows(ReportCompiler.Failure.class, () -> AnalysisBinding.validate(ds, "/"));
        metric.remove("alias");
        assertEquals(List.of("region", "amount"), AnalysisBinding.columns(q, "/"));
        ((ObjectNode) ds.at("/fields/2")).put("type", "string");
        assertThrows(ReportCompiler.Failure.class, () -> AnalysisBinding.validate(ds, "/"));
    }

    @Test
    void wireNullsAreOptionalButFiltersAndLimitsArePartOfIdentity() throws Exception {
        var query = (ObjectNode) JSON.readTree("""
                {"type":"aggregate","modelCode":"orders","limit":5,"filters":[{"field":"city","operator":"eq","value":"HZ"}]}
                """);
        var hash = AnalyticsQueryFingerprint.of(query);
        query.putNull("timeRange");
        ((ObjectNode)query.at("/filters/0")).putNull("children");
        assertEquals(hash, AnalyticsQueryFingerprint.of(query));
        assertNotEquals(hash, AnalyticsQueryFingerprint.of(query.put("limit", 6)));
        query.put("limit", 5).remove("filters");
        assertNotEquals(hash, AnalyticsQueryFingerprint.of(query));
    }
}

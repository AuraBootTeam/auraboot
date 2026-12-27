package com.auraboot.framework.agent.provider;

import com.auraboot.framework.semantic.dto.SemanticMetaResponse;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;

class MetricDiscoveryTest {
    @Test void requireCurrentModelAndEveryGrantForPublishedMetricNames() {
        var catalog = new SemanticMetaResponse();
        var model = new SemanticMetaResponse.ModelMeta();
        model.setModelRef("contract");
        var kpi = new SemanticMetaResponse.MetricMeta();
        kpi.setLabel(Map.of("zh-CN", "已签金额"));
        kpi.setRequiredPermissions(List.of("sales", "commercial"));
        model.setMetrics(List.of(kpi));
        catalog.setModels(List.of(model));
        var grants = Set.of("sales", "commercial");
        assertEquals(List.of("已签金额"), MetricDiscovery.governed(catalog, "contract", grants::contains));
        assertEquals(List.of(), MetricDiscovery.governed(catalog, "account", grants::contains));
        assertEquals(List.of(), MetricDiscovery.governed(catalog, "contract", "sales"::equals));
    }
}

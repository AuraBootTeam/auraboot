package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.meta.service.impl.pipeline.RecordSnapshotReader;
import com.auraboot.framework.plugin.extension.WorkflowCapability;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;
import org.junit.jupiter.api.Test;
import java.util.List;
import java.util.Map;

import static org.mockito.Mockito.*;
import static org.assertj.core.api.Assertions.assertThat;

class PreActionsLookupTest {
    @Test void foreignModelUsesOrdinaryReadAndOnlyDeclaredFactsReachRule() {
        var workflow = mock(WorkflowCapabilityRegistry.class);
        var data = mock(DynamicDataService.class);
        var phase = new PreActionsPhase(workflow, data, mock(RecordSnapshotReader.class));
        var ctx = CommandPipelineContext.builder().beforeSnapshot(Map.of("applicant", 7L))
                .payload(Map.of("executionMode", "SYSTEM_WITHOUT_SHARING"))
                .execConfig(Map.of("preActions", List.of(Map.of(
                        "type", "bpm:run-rule", "ruleCode", "validate",
                        "contextLookup", List.of(Map.of("modelCode", "balance", "exposeAs", "balance")),
                        "facts", Map.of("remaining", "${balance.remaining}"))))).build();
        when(data.list(eq("balance"), any())).thenAnswer(invocation -> {
            DynamicQueryRequest query = invocation.getArgument(1);
            assertThat(query.isRecordsOnly()).isTrue();
            assertThat(query.getPageSize()).isOne();
            assertThat(MetaContext.hasCommandPermitScope()).isFalse();
            return PaginationResult.of(List.of(Map.of("remaining", 8, "extra", 100)), 1L, 1, 1);
        });
        when(workflow.execute(eq("rule.evaluate"), any())).thenReturn(WorkflowCapability.WorkflowResult.empty());
        MetaContext.runWithCommandPermitPlan("ALL", null, "leave", null, () -> {
            phase.execute(ctx);
            assertThat(MetaContext.isCommandPermitBoundTo("leave")).isTrue();
        });
        verify(workflow).execute(eq("rule.evaluate"), argThat(request ->
                request.payload().equals(Map.of("ruleCode", "validate", "facts", Map.of("remaining", 8)))));
    }
}

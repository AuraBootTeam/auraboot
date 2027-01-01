package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.behavior.outcome.AnalyticsCommandOutcomePublisher;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.service.IdempotencyService;
import com.auraboot.framework.meta.service.InvariantEngine;
import com.auraboot.framework.meta.service.impl.CommandEffectExecutor;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.module.meta.event.DomainEventPublisher;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class CompletionPhaseClusterAcceptanceTest {
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final CommandEffectExecutor effects = mock(CommandEffectExecutor.class);
    private final IdempotencyService outcomes = mock(IdempotencyService.class);
    private final CompletionPhase phase = new CompletionPhase(effects, mock(InvariantEngine.class),
            events, outcomes, null, null, null, mock(AnalyticsCommandOutcomePublisher.class));

    private CommandPipelineContext request() {
        var request = new CommandExecuteRequest();
        request.setClientRequestId("approve");
        var command = new CommandDefinition();
        command.setCode("orders:approve");
        command.setModelCode("orders");
        return CommandPipelineContext.builder().commandCode(command.getCode()).command(command)
                .request(request).tenantId(8L).userId(9L).currentPhase("completion")
                .idempotencyIntent(Map.of("actorUserId",9L))
                .handlerResults(Map.of("async",true,"taskCode","task","taskType","command-handler")).build();
    }

    @Test void onlyAcceptanceIsAuditedAndNoCompletionIsEmitted() {
        var ctx = request();
        ctx.setClusterSubmittedTaskCode("task");
        phase.execute(ctx);
        verifyNoInteractions(events);
        var order = inOrder(outcomes,effects);
        order.verify(outcomes).recordScopedOutcome(eq("approve"),eq("orders:approve"),anyMap(),anyMap(),eq(8L));
        order.verify(effects).saveJoinedAudit(eq(8L),eq("orders:approve"),isNull(),eq(9L),anyMap(),
                eq(ctx.getHandlerResults()),anyLong(),eq("async_accepted"),anyMap());
    }

    @Test void mismatchStopsBeforeAnyEffect() {
        var ctx = request();
        ctx.setClusterSubmittedTaskCode("other");
        assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(IllegalStateException.class);
        verifyNoInteractions(events,effects,outcomes);
    }

    @Test void ordinaryHandlerResultsCannotSuppressExecutionEvents() {
        TransactionSynchronizationManager.initSynchronization();
        try {
            phase.execute(request());
            verify(events).publishCommandCompleted(eq("orders:approve"),any(),eq(8L),any(),eq("orders"),
                    anyMap(),eq(9L),any(),anyMap());
            assertThat(TransactionSynchronizationManager.getSynchronizations()).hasSize(1);
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }
}

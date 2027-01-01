package com.auraboot.framework.meta.service.impl.pipeline;

import com.auraboot.framework.meta.service.impl.pipeline.phases.*;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.List;

/**
 * Configures the command pipeline phase ordering.
 * Pre-guard phases run before the concurrency lock; guarded phases run inside it.
 */
@Configuration
public class CommandPipelineConfiguration {

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private List<CommandEventSourceGuard> eventSourceGuards = List.of();

    @Bean
    public CommandPipeline commandPipeline(
            // Pre-guard phases (Order 100-400)
            LoadPhase loadPhase,
            CommandAuthorizationPhase commandAuthorizationPhase,
            CommandInvocationAuthorizationPhase commandInvocationAuthorizationPhase,
            CommandTargetScopePhase commandTargetScopePhase,
            SchemaValidatePhase schemaValidatePhase,
            CommandInputFieldAuthorizationPhase inputFieldAuthorizationPhase,
            EntitlementPhase entitlementPhase,
            // Guarded phases (Order 500-1400)
            SodCheckPhase sodCheckPhase,
            CommandSubjectAcknowledgementPhase subjectAcknowledgementPhase,
            IdempotencyPhase idempotencyPhase,
            CommandTargetVersionLockPhase commandTargetVersionLockPhase,
            PermitPlanAssemblyPhase permitPlanAssemblyPhase,
            StateCheckPhase stateCheckPhase,
            AssertPhase assertPhase,
            PreActionsPhase preActionsPhase,
            PreInvariantPhase preInvariantPhase,
            AutoSetPhase autoSetPhase,
            FieldMapPhase fieldMapPhase,
            ComputedFieldsPhase computedFieldsPhase,
            HandlerPhase handlerPhase,
            PostExecutionPhase postExecutionPhase,
            CompletionPhase completionPhase) {

        List<CommandPhase> preGuardPhases = List.of(
                loadPhase,
                commandAuthorizationPhase,
                commandInvocationAuthorizationPhase,
                commandTargetScopePhase,
                schemaValidatePhase,
                inputFieldAuthorizationPhase,
                entitlementPhase
        );

        List<CommandPhase> guardedPhases = List.of(
                sodCheckPhase,
                // Host-issued original-subject facts are current even when idempotency replays a cached outcome.
                subjectAcknowledgementPhase,
                // Replay is allowed only after every enforcing authorization gate, including the
                // target-row BOLA gate. The atomic database claim then fences handler execution; a
                // non-replay locks/rechecks the target version.
                idempotencyPhase,
                commandTargetVersionLockPhase,
                // Assemble the permit plan right after the last authorization gate (SoD) and before
                // any invariant/mutation phase — the boundary's whole decision is known here (§11.15).
                permitPlanAssemblyPhase,
                stateCheckPhase,
                assertPhase,
                preActionsPhase,
                preInvariantPhase,
                autoSetPhase,
                fieldMapPhase,
                computedFieldsPhase,
                handlerPhase,
                postExecutionPhase,
                completionPhase
        );

        if (!eventSourceGuards.isEmpty()) {
            var guards = List.copyOf(eventSourceGuards);
            var phases = new java.util.ArrayList<>(guardedPhases);
            phases.add(phases.indexOf(permitPlanAssemblyPhase) + 1, new CommandPhase() {
                @Override public String name() { return "event_source_readiness"; }
                @Override public boolean shouldSkip(CommandPipelineContext ctx) {
                    return ctx.getRequest() != null && ctx.getRequest().isDryRun();
                }
                @Override public void execute(CommandPipelineContext ctx) {
                    for (var guard : guards) guard.requireReady(ctx.getTenantId(), ctx.getCommand().getCode());
                }
            });
            guardedPhases = List.copyOf(phases);
        }
        return new CommandPipeline(preGuardPhases, guardedPhases);
    }
}

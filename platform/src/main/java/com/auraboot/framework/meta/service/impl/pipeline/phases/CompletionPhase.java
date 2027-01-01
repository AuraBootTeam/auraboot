package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.meta.service.impl.AsyncTaskExecutionContext;
import com.auraboot.framework.meta.service.impl.AsyncPipelineReview;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.constant.CommandResultCachePolicy;
import com.auraboot.framework.connector.service.ApiConnectorService;
import com.auraboot.framework.meta.entity.BindingRule;
import com.auraboot.framework.meta.service.IdempotencyService;
import com.auraboot.framework.meta.service.InvariantEngine;
import com.auraboot.framework.meta.service.impl.CommandAuditPayloads;
import com.auraboot.framework.meta.service.impl.CommandEffectExecutor;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPhase;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.webhook.service.WebhookDispatcher;
import com.auraboot.module.meta.event.DomainEventPublisher;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.util.StringUtils;

import java.util.*;

/**
 * Effect, domain event, webhook/api-call (after-commit), post-invariant, idempotency record, audit.
 */
@Slf4j
@Component
@Order(1400)
@RequiredArgsConstructor
public class CompletionPhase implements CommandPhase {

    private final CommandEffectExecutor effectExecutor;
    private final InvariantEngine invariantEngine;
    private final DomainEventPublisher domainEventPublisher;
    private final IdempotencyService idempotencyService;
    private final ApiConnectorService apiConnectorService;
    private final WebhookDispatcher webhookDispatcher;
    private final ObjectMapper objectMapper;
    private final com.auraboot.framework.behavior.outcome.AnalyticsCommandOutcomePublisher analyticsOutcomes;

    @Override public String name() { return "completion"; }

    @Override
    public void execute(CommandPipelineContext ctx) {
        boolean cacheResult = CommandResultCachePolicy.enabled(ctx.getExecConfig());
        String submittedTask = ctx.getClusterSubmittedTaskCode();
        boolean accepted = submittedTask != null;
        if (accepted && (!cacheResult || ctx.getRequest() == null || ctx.getRequest().isDryRun()
                || !StringUtils.hasText(ctx.getRequest().getClientRequestId())
                || !StringUtils.hasText(submittedTask) || AsyncTaskExecutionContext.pipelineReview() != null
                || !submittedTask.equals(ctx.getHandlerResults().get("taskCode"))
                || !Boolean.TRUE.equals(ctx.getHandlerResults().get("async"))
                || !"command-handler".equals(ctx.getHandlerResults().get("taskType"))
                || ctx.getRulesByType().values().stream().anyMatch(rules -> !rules.isEmpty()))) {
            throw new IllegalStateException("Invalid cluster command acceptance");
        }
        boolean dryRun = ctx.getRequest() != null && ctx.getRequest().isDryRun();

        // EFFECT phase (PR-62 R2-N2): effectExecutor.executeEffectPhase writes
        // to ab_outbox and the event store via MyBatis mappers — both inherit
        // the caller's transaction (no REQUIRES_NEW, no @Async, no external
        // messaging). Under dry-run the outer transaction is already marked
        // rollback-only (CommandExecutorImpl:140) so these writes are
        // discarded by Postgres at rollback time. We intentionally LEAVE the
        // call active so the dry-run exercises the exact rollback envelope
        // that production relies on. If a future refactor introduces any
        // write that escapes the outer transaction (Kafka publish, WebSocket
        // emit, HTTP call, REQUIRES_NEW, @Async), this call MUST be gated
        // behind `if (!dryRun)` — see learning-loop.md "Plugin handler
        // dry-run contract".
        var effectRules = ctx.getRulesByType().getOrDefault("effect", Collections.emptyList());
        if (dryRun) {
            log.info("Dry-run: effect phase ran under rollback envelope for command {} ({} effect rules)",
                    ctx.getCommand().getCode(), effectRules.size());
        }
        effectExecutor.executeEffectPhase(effectRules, ctx.getCommand(), ctx.getPayload(),
                ctx.getFieldMapResults(), ctx.getTenantId(), ctx.getUserId(),
                ctx.getRequest(), ctx.getTargetState());

        // DOMAIN_EVENT phase — skipped under dry-run (PR-56 C4). The event
        // bus fan-out triggers AFTER_COMMIT listeners (AuditTrailEventListener
        // writes to ab_audit_trail via its own REQUIRES_NEW transaction);
        // setRollbackOnly already suppresses AFTER_COMMIT, but we avoid
        // even publishing the event to keep any @EventListener that runs
        // IN_COMMIT / immediately (non-transactional) from firing.
        // The Worker owns the execution event. Publishing it here would run listeners
        // (including external notifications) even if the task is subsequently rejected.
        if (accepted) {
            log.debug("Queued asynchronous command {}", ctx.getCommandCode());
        } else if (!dryRun) {
            publishDomainEvent(ctx);
        } else {
            log.info("Dry-run: skipped domain event publication for command {}", ctx.getCommand().getCode());
        }

        // API_CALL and WEBHOOK — schedule for after-commit.
        // Under dry-run we don't even register the afterCommit callback:
        // the tx is rollback-only so it would never fire anyway, but
        // declining registration makes the intent explicit.
        List<BindingRule> apiCallRules = ctx.getRulesByType().getOrDefault("api_call", Collections.emptyList());
        List<BindingRule> webhookRules = ctx.getRulesByType().getOrDefault("webhook", Collections.emptyList());
        if (dryRun) {
            if (!apiCallRules.isEmpty() || !webhookRules.isEmpty()) {
                log.info("Dry-run: skipped api_call/webhook registration (api={}, webhook={}) for command {}",
                        apiCallRules.size(), webhookRules.size(), ctx.getCommand().getCode());
            }
        } else if (!apiCallRules.isEmpty() || !webhookRules.isEmpty()) {
            final var payload = new HashMap<>(ctx.getPayload());
            final var handlerResults = new HashMap<>(ctx.getHandlerResults());
            final var command = ctx.getCommand();
            final var tenantId = ctx.getTenantId();

            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    try {
                        if (!apiCallRules.isEmpty()) {
                            executeApiCallPhase(apiCallRules, payload, handlerResults);
                        }
                        if (!webhookRules.isEmpty()) {
                            executeWebhookPhase(webhookRules, command, payload, handlerResults, tenantId);
                        }
                    } catch (Exception e) {
                        log.warn("After-commit API_CALL/WEBHOOK execution failed: {}", e.getMessage());
                    }
                }
            });
        }

        // POST_INVARIANT
        invariantEngine.evaluatePostInvariants(
                ctx.getTenantId(), ctx.getCommand().getCode(), ctx.getCommand().getModelCode(),
                ctx.getPayload(), ctx.getRequest() != null ? ctx.getRequest().getTargetRecordId() : null,
                ctx.getTargetState());

        // A failed outcome write must roll back the command mutation as well.
        analyticsOutcomes.record(ctx);

        var review=AsyncTaskExecutionContext.pipelineReview();
        // Save idempotency record
        if (cacheResult && StringUtils.hasText(ctx.getRequest().getClientRequestId())) {
            var resultData = ctx.resultData();
            if (ctx.getIdempotencyIntent() == null) {
                throw new IllegalStateException("Command idempotency intent was not claimed");
            }
            idempotencyService.recordScopedOutcome(ctx.getRequest().getClientRequestId(),
                    review==null ? ctx.getCommandCode() : AsyncPipelineReview.OPERATION, ctx.getIdempotencyIntent(), resultData, ctx.getTenantId());
        }

        // Cluster acceptance and reviewed execution require a durable audit before commit.
        final long execTimeMs = System.currentTimeMillis() - ctx.getStartTime();
        ctx.getPhaseTimings().put(ctx.getCurrentPhase(), System.currentTimeMillis() - ctx.getCurrentPhaseStart());
        final var auditTimings = new LinkedHashMap<>(ctx.getPhaseTimings());
        final var auditPayload = CommandAuditPayloads.withAuditContext(
                ctx.getPayload(), ctx.getRequest().getAuditContext());
        final var auditResult = new HashMap<>(ctx.getFieldMapResults());
        auditResult.putAll(ctx.getHandlerResults());
        final var tenantId = ctx.getTenantId();
        final var commandCode = ctx.getCommandCode();
        final var commandPid = ctx.getCommand().getPid();
        final var userId = ctx.getUserId();
        final var phase = ctx.getCurrentPhase();

        // PR-56 C4: skip audit log registration under dry-run. The outer
        // transaction is rollback-only so afterCommit would not fire, but
        // we also don't want to churn TransactionSynchronizationManager
        // state when we know the success path is synthetic.
        if (accepted) {
            effectExecutor.saveJoinedAudit(tenantId,commandCode,commandPid,userId,
                    auditPayload,auditResult,execTimeMs,"async_accepted",auditTimings);
        } else if (review!=null) {
            effectExecutor.saveJoinedAudit(tenantId,commandCode,commandPid,userId,
                    auditPayload,auditResult,execTimeMs,phase,auditTimings);
            review.completed(ctx);
        } else if (!dryRun) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    effectExecutor.saveAuditLog(tenantId, commandCode, commandPid, userId,
                            auditPayload, auditResult, true, null, execTimeMs, phase, auditTimings);
                }
            });
        } else {
            log.info("Dry-run: skipped audit log registration for command {}", commandCode);
        }

        log.info("Command {} executed successfully in {}ms{}", ctx.getCommandCode(), execTimeMs,
                dryRun ? " (dry-run)" : "");
    }

    // ==================== Inlined delegate methods ====================

    private void publishDomainEvent(CommandPipelineContext ctx) {
        // Never silently downgrade a claimed command to a transient event identity.
        Long claimId = null;
        if (ctx.getClaimedRequestId() != null) {
            String operation = AsyncTaskExecutionContext.pipelineReview() == null
                    ? ctx.getCommandCode() : AsyncPipelineReview.OPERATION;
            claimId = idempotencyService.processingClaimId(ctx.getClaimedRequestId(), operation, ctx.getTenantId());
            if (claimId <= 0) throw new IllegalStateException("Invalid processing command claim");
        }
        try {
            String recordId = resolveEventRecordId(ctx);
            String actorName = MetaContext.exists() ? MetaContext.getCurrentUsername() : null;
            Map<String, Object> extraMeta = new HashMap<>();
            if (ctx.getRequest() != null && ctx.getRequest().getAuditContext() != null) {
                Object depth = ctx.getRequest().getAuditContext().get("policyActionDepth");
                if (depth instanceof Number) extraMeta.put("policyActionDepth", depth);
            }
            if (ctx.getBeforeSnapshot() != null) {
                extraMeta.put("beforeSnapshot", ctx.getBeforeSnapshot());
            }
            // Preserve the public operation type while conveying the server-executed
            // transition. The request may say UPDATE and omit the configured state.
            Map<String, Object> execution = ctx.getExecConfig();
            if (execution != null && "state_transition".equalsIgnoreCase(
                    String.valueOf(execution.get("type")))
                    && execution.get("stateField") instanceof String stateField
                    && StringUtils.hasText(stateField)
                    && execution.get("toState") instanceof String toState
                    && StringUtils.hasText(toState)) {
                extraMeta.put("commandStateTransition", Map.of("stateField", stateField, "toState", toState));
            }
            String code = ctx.getCommand().getCode();
            String type = resolveOperationType(ctx);
            String model = ctx.getCommand().getModelCode();
            if (claimId == null) {
                domainEventPublisher.publishCommandCompleted(code, type, ctx.getTenantId(), recordId, model,
                        ctx.getPayload(), ctx.getUserId(), actorName, extraMeta);
            } else {
                domainEventPublisher.publishCommandCompleted(code, type, ctx.getTenantId(), recordId, model,
                        ctx.getPayload(), ctx.getUserId(), actorName, extraMeta, claimId);
            }
        } catch (org.springframework.dao.CannotSerializeTransactionException conflict) {
            throw conflict;
        } catch (Exception e) {
            if (AsyncTaskExecutionContext.pipelineReview()!=null)
                throw new IllegalStateException("Pipeline event publication failed",e);
            log.warn("Failed to publish domain event for command {}: {}", ctx.getCommand().getCode(), e.getMessage());
        }
    }

    private String resolveEventRecordId(CommandPipelineContext ctx) {
        String target = ctx.getRequest() != null ? ctx.getRequest().getTargetRecordId() : null;
        if (StringUtils.hasText(target)) return target;

        // Creation has no input target. Use only the server execution result of
        // a published create command; client payload and read results are not evidence.
        Map<String, Object> execution = ctx.getExecConfig();
        if (execution == null) return null;
        Object params = execution.get("handlerParams");
        boolean createsRecord = "create".equalsIgnoreCase(String.valueOf(execution.get("type")))
                || params instanceof Map<?, ?> handlerParams
                && "create".equalsIgnoreCase(String.valueOf(handlerParams.get("targetRecordAction")));
        if (!createsRecord) return null;
        Object created = ctx.resultData().get("recordPid");
        return created instanceof String pid && StringUtils.hasText(pid) ? pid : null;
    }

    private String resolveOperationType(CommandPipelineContext ctx) {
        if (ctx.getRequest() != null && StringUtils.hasText(ctx.getRequest().getOperationType())) {
            return ctx.getRequest().getOperationType();
        }
        Object configuredType = ctx.getExecConfig() != null ? ctx.getExecConfig().get("type") : null;
        if (configuredType instanceof String type && StringUtils.hasText(type)) {
            return type;
        }
        return "unknown";
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> executeApiCallPhase(List<BindingRule> apiCallRules,
                                                     Map<String, Object> payload,
                                                     Map<String, Object> handlerResults) {
        Map<String, Object> apiResults = new HashMap<>();
        for (BindingRule rule : apiCallRules) {
            if (rule.getEnabled() != null && !rule.getEnabled()) {
                continue;
            }
            try {
                Map<String, Object> config = objectMapper.readValue(rule.getConfig(), Map.class);
                String connectorPid = (String) config.get("connectorPid");
                String endpointCode = (String) config.get("endpointCode");

                Map<String, Object> params = new HashMap<>(payload);
                params.putAll(handlerResults);

                Map<String, Object> result = apiConnectorService.invoke(connectorPid, endpointCode, params);
                if (result != null) {
                    apiResults.putAll(result);
                }
                log.debug("API_CALL rule executed: connector={}, endpoint={}", connectorPid, endpointCode);
            } catch (Exception e) {
                log.warn("API_CALL rule execution failed: {}", e.getMessage());
            }
        }
        return apiResults;
    }

    private void executeWebhookPhase(List<BindingRule> webhookRules,
                                      com.auraboot.framework.meta.entity.CommandDefinition command,
                                      Map<String, Object> payload,
                                      Map<String, Object> results,
                                      Long tenantId) {
        for (BindingRule rule : webhookRules) {
            if (rule.getEnabled() != null && !rule.getEnabled()) {
                continue;
            }
            try {
                String eventType = StringUtils.hasText(rule.getEventType())
                        ? rule.getEventType()
                        : command.getCode();

                Map<String, Object> webhookPayload = new HashMap<>();
                webhookPayload.put("commandCode", command.getCode());
                webhookPayload.put("modelCode", command.getModelCode());
                webhookPayload.put("payload", payload);
                webhookPayload.put("result", results);

                webhookDispatcher.dispatch(eventType, webhookPayload, tenantId);
                log.debug("WEBHOOK rule dispatched: eventType={}", eventType);
            } catch (Exception e) {
                log.warn("WEBHOOK rule dispatch failed: {}", e.getMessage());
            }
        }
    }
}

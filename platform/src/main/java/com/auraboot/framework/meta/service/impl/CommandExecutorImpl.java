package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.lock.RedisDistributedLock;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.redis.core.StringRedisTemplate;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.entitlement.spi.EntitlementChecker;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.exception.ValidationException;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.module.meta.event.DomainEventPublisher;
import com.auraboot.framework.meta.mapper.BindingRuleMapper;
import com.auraboot.framework.meta.mapper.CommandDefinitionMapper;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.connector.service.ApiConnectorService;
import com.auraboot.framework.meta.service.ChangeTracker;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.webhook.service.WebhookDispatcher;
import com.auraboot.framework.meta.service.CommandExecutor;
import com.auraboot.framework.meta.service.ConcurrencyGuard;
import com.auraboot.framework.meta.service.IdempotencyService;
import com.auraboot.framework.meta.service.InvariantEngine;
import com.auraboot.framework.i18n.service.I18nService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.ValidationService;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.auraboot.module.bitemporal.service.BiTemporalService;
import io.micrometer.observation.annotation.Observed;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import com.auraboot.framework.meta.service.impl.pipeline.CommandPipeline;
import com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;

import java.util.*;

/**
 * Command Executor implementation.
 * Executes commands through the pipeline:
 * Load → Schema Validate → Idempotency → STATE_CHECK → ASSERT → PRE_INVARIANT → FIELD_MAP → HANDLER → EFFECT → POST_INVARIANT → Audit
 *
 * @author AuraBoot Team
 * @since 2.3.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class CommandExecutorImpl implements CommandExecutor {

    private final CommandDefinitionMapper commandDefinitionMapper;
    private final BindingRuleMapper bindingRuleMapper;
    private final CommandMetadataCacheService commandMetadataCache;
    private final DynamicDataMapper dynamicDataMapper;
    private final DynamicDataService dynamicDataService;
    private final ApplicationContext applicationContext;
    private final MetaModelService metaModelService;
    private final IdempotencyService idempotencyService;
    private final ConcurrencyGuard concurrencyGuard;
    private final InvariantEngine invariantEngine;
    private final ChangeTracker changeTracker;
    private final WebhookDispatcher webhookDispatcher;
    private final ApiConnectorService apiConnectorService;
    private final ExtensionRegistry extensionRegistry;
    private final CommandSpelEvaluator spelEvaluator;
    private final CommandCascadeDeleteExecutor cascadeDeleteExecutor;
    private final CommandSideEffectExecutor sideEffectExecutor;
    private final DomainEventPublisher domainEventPublisher;
    private final CommandFieldMapExecutor fieldMapExecutor;
    private final CommandStateCheckExecutor stateCheckExecutor;
    private final CommandEffectExecutor effectExecutor;
    private final CommandAutoSetExecutor autoSetExecutor;
    private final ValidationService validationService;
    private final EntitlementChecker entitlementChecker;
    private final RollUpFieldRegistry rollUpFieldRegistry;
    private final RollUpSummaryService rollUpSummaryService;
    private final PayloadTemporalNormalizer payloadTemporalNormalizer;
    private final com.auraboot.framework.meta.service.impl.pipeline.RecordSnapshotReader recordSnapshotReader;

    @Autowired
    @org.springframework.context.annotation.Lazy
    private CommandPipeline commandPipeline;

    @Autowired
    private CommandExecutionTransaction executionTransaction;

    @Autowired(required = false)
    private I18nService i18nService;

    @Autowired(required = false)
    private SodService sodService;

    @Autowired(required = false)
    private BiTemporalService biTemporalService;

    @Autowired(required = false)
    private com.auraboot.framework.infrastructure.metrics.CommandMetrics commandMetrics;

    @Autowired(required = false)
    private CommandResultProjectionService resultProjection;

    @Autowired(required = false)
    private com.auraboot.framework.governance.service.GovernanceSnapshotService governanceSnapshotService;

    /** Cache for column existence checks — table structure rarely changes. Bounded to prevent OOM. */

    @Autowired(required = false)
    private NativeBusinessCreateBoundary nativeCreation;

    private CommandExecuteResult projectForCaller(CommandPipelineContext context, CommandExecuteResult result) {
        if (com.auraboot.framework.meta.security.NativeBusinessCommandContract.declaresCreation(context)) {
            if (nativeCreation == null) throw new AccessDeniedException("Native creation boundary is unavailable");
            nativeCreation.authorizeOutcome(context, result.getData());
        }
        if (context.getBusinessTargetAuthorization() == null) return result;
        if (resultProjection == null) throw new AccessDeniedException("Business result projection service is unavailable");
        result.setData(resultProjection.project(context,result.getData()));
        return result;
    }

    private RequestAdmission requestAdmission = new RequestAdmission("", 250);

    @org.springframework.beans.factory.annotation.Autowired
    void configureRequestAdmission(
            @org.springframework.beans.factory.annotation.Value("${aura.commands.request-admission:}") String spec,
            @org.springframework.beans.factory.annotation.Value("${aura.commands.serializable-admission-wait-ms:250}") int wait,
            @org.springframework.beans.factory.annotation.Value("${aura.commands.shared-request-admission:false}") boolean shared,
            ObjectProvider<StringRedisTemplate> templates) {
        StringRedisTemplate redis = shared && !spec.isBlank() ? templates.getIfAvailable() : null;
        requestAdmission = new RequestAdmission(spec, wait, redis == null ? null : new RedisDistributedLock(redis));
    }

    @Override
    @Observed(name = "command.execute", contextualName = "command-pipeline")
    public CommandExecuteResult execute(String commandCode, CommandExecuteRequest request) {
        if (requestAdmission.enabled(commandCode) && !request.isDryRun()) {
            return requestAdmission.call(commandCode, MetaContext.getCurrentTenantId(), request.getPayload(),
                    () -> executeRequest(commandCode, request));
        }
        return executeRequest(commandCode, request);
    }

    private CommandExecuteResult executeRequest(String commandCode, CommandExecuteRequest request) {
        if (request.getExpectedVersion() != null && request.getClientRequestId() != null
                && !request.getClientRequestId().isBlank() && request.getTargetRecordPid() != null
                && !request.getTargetRecordPid().isBlank()) {
            return executionTransaction.execute(commandCode, request.isDryRun(), true,
                    () -> executeInTransaction(commandCode, request));
        }
        return executionTransaction.execute(commandCode, request.isDryRun(), () -> executeInTransaction(commandCode, request));
    }

    private CommandExecuteResult executeInTransaction(String commandCode, CommandExecuteRequest request) {
        var review=AsyncTaskExecutionContext.pipelineReview();
        if (review!=null) return review.execute(commandCode,request,()->runPipeline(commandCode,request));
        return runPipeline(commandCode,request);
    }

    private CommandExecuteResult runPipeline(String commandCode, CommandExecuteRequest request) {
        log.info("Executing command: {}", commandCode);
        long startTime = System.currentTimeMillis();
        io.micrometer.core.instrument.Timer.Sample metricsSample = commandMetrics != null ? commandMetrics.startTimer() : null;

        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();

        CommandPipelineContext ctx = CommandPipelineContext.builder()
                .commandCode(commandCode)
                .request(request)
                .tenantId(tenantId)
                .userId(userId)
                .startTime(startTime)
                .build();

        // The command transaction marks dry-run rollback-only before entering this pipeline.

        try {
            // Pre-guard phases: Load, SchemaValidate, Idempotency, Entitlement
            CommandExecuteResult shortCircuit = commandPipeline.executePreGuardPhases(ctx);
            if (shortCircuit != null) {
                shortCircuit = projectForCaller(ctx, shortCircuit);
                if (request.isDryRun()) {
                    shortCircuit.setPhaseReached("completed_dry_run");
                }
                return shortCircuit;
            }

            // Execute guarded phases (optionally wrapped in concurrency guard)
            java.util.function.Supplier<CommandExecuteResult> guardedPipeline =
                    () -> commandPipeline.executeGuardedPhases(ctx);

            CommandExecuteResult result;
            boolean guardHeld = executionTransaction.holdsConcurrencyGuard(commandCode, ctx.getConcurrencyKey());
            if (ctx.getConcurrencyKey() != null && !guardHeld) {
                result = concurrencyGuard.executeWithLock(ctx.getConcurrencyKey(), ctx.getLockTimeoutMs(), guardedPipeline);
            } else {
                result = guardedPipeline.get();
            }

            result = projectForCaller(ctx, result);
            if (request.isDryRun()) {
                result.setPhaseReached("completed_dry_run");
            }

            // Record success metrics
            if (metricsSample != null && commandMetrics != null) {
                commandMetrics.recordCommandExecution(metricsSample, commandCode, result.getCommandCode(), true);
            }

            return result;

        } catch (Exception e) {
            long executionTimeMs = System.currentTimeMillis() - startTime;
            String phaseReached = ctx.getCurrentPhase() != null ? ctx.getCurrentPhase() : "init";
            log.error("Command {} failed at phase {}: {}", commandCode, phaseReached, e.getMessage());

            // Record failure metrics
            if (metricsSample != null && commandMetrics != null) {
                commandMetrics.recordCommandExecution(metricsSample, "unknown", "unknown", false);
            }

            // Audit log for failure — skipped under dry-run (PR-56 C4) so
            // operators do not see synthetic dry-run failures mixed with
            // real ones in ab_command_audit_log. The exception itself
            // still propagates to GlobalExceptionHandler unchanged.
            if (request.isDryRun()) {
                log.info("Dry-run: audit log skipped for failed command {} at phase {}",
                        commandCode, phaseReached);
            } else {
                Map<String, Long> phaseTimings = ctx.getPhaseTimings();
                if (ctx.getCurrentPhase() != null) {
                    phaseTimings.put(ctx.getCurrentPhase(), System.currentTimeMillis() - ctx.getCurrentPhaseStart());
                }
                String denyReason = denialAuditReason(ctx);
                String auditError = denyReason != null ? denyReason + " | " + e.getMessage() : e.getMessage();
                effectExecutor.saveAuditLog(tenantId, commandCode, null, userId,
                        CommandAuditPayloads.withAuditContext(request.getPayload(), request.getAuditContext()),
                        null, false, auditError, executionTimeMs, phaseReached, phaseTimings);
            }

            // Invocation authorization can reject before HandlerPhase translates the SPI error.
            if (e instanceof com.auraboot.framework.plugin.extension.PluginCommandRejectionException rejection) {
                ResponseCode responseCode = switch (rejection.code()) {
                    case INVALID_ARGUMENT, BUSINESS_RULE_BLOCKED -> ResponseCode.BadParam;
                };
                throw new BusinessException(responseCode, "$i18n:" + rejection.messageKey(), rejection,
                        rejection.messageArgs());
            }
            if (e instanceof org.springframework.web.server.ResponseStatusException status
                    && status.getStatusCode().is4xxClientError()) {
                throw status;
            }
            if (e instanceof BusinessException || e instanceof ValidationException
                    || e instanceof com.auraboot.framework.exception.ConflictException
                    || e instanceof com.auraboot.framework.meta.exception.RecordVersionConflictException
                    || e instanceof org.springframework.dao.DataAccessException
                    || e instanceof AccessDeniedException
                    || e instanceof com.auraboot.framework.meta.exception.MetaRecordNotFoundException) {
                throw e;
            }
            // Unclassified failures (NPE, serialization, infra errors) are server
            // faults, not client input errors: map to SystemError, keep the cause
            // in server logs, and hand the client an opaque correlation reference
            // instead of leaking internal exception messages.
            String errorRef = java.util.UUID.randomUUID().toString().substring(0, 8);
            log.error("Unclassified command execution failure ref={}", errorRef, e);
            throw new BusinessException(ResponseCode.SystemError,
                    "Command execution failed. Reference: " + errorRef);
        }
    }

    /**
     * The structured reason a command was refused at the boundary, folded into the failure audit so a
     * denial is machine-readable in {@code ab_command_audit_log} rather than only a generic exception
     * string (authz §11.15 — closing the silent-failure gap, net gap ④/⑤). Prefers the assembled
     * permit plan's reason; falls back to the authorization verdict, because a granter/gate denial
     * throws before the plan is assembled, leaving only the verdict the granter recorded. Returns
     * {@code null} when the failure was not a boundary denial, so ordinary errors audit unchanged.
     *
     * <p>Package-private + static: pure, so the audited reason is tested directly with no execution
     * wiring.</p>
     */
    static String denialAuditReason(CommandPipelineContext ctx) {
        if (ctx == null) {
            return null;
        }
        CommandPermitPlan plan = ctx.getPermitPlan();
        if (plan != null && plan.isDenied()) {
            return "boundary_denied[" + plan.deniedByPhase() + ":" + plan.reasonCode() + "]";
        }
        CommandAuthorizationVerdict verdict = ctx.getAuthorizationVerdict();
        if (verdict != null && verdict.isDenied()) {
            String required = verdict.requiredPermissions() == null || verdict.requiredPermissions().isEmpty()
                    ? "" : " requires=" + String.join(",", verdict.requiredPermissions());
            return "boundary_denied[authorization:" + verdict.reason() + required + "]";
        }
        return null;
    }

}

package com.auraboot.framework.automation.trigger.impl;

import com.auraboot.framework.automation.EmployeeAuditScope;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.automation.workflow.AutomationWorkflowRuntime;
import com.auraboot.framework.automation.entity.Automation;
import com.auraboot.framework.automation.entity.AutomationAction;
import com.auraboot.framework.automation.entity.AutomationLog;
import com.auraboot.framework.automation.entity.AutomationLog.ActionResult;
import com.auraboot.framework.automation.entity.TriggerConfig;
import com.auraboot.framework.automation.executor.ActionExecutor;
import com.auraboot.framework.automation.mapper.AutomationLogMapper;
import com.auraboot.framework.automation.mapper.AutomationMapper;
import com.auraboot.framework.automation.trigger.AutomationTriggerService;
import com.auraboot.framework.automation.util.SpelSafetyGuard;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.decision.ast.Scope;
import com.auraboot.framework.decision.rule.DecisionBinding;
import com.auraboot.framework.decision.rule.RuleBindingKind;
import com.auraboot.framework.decision.rule.RuleConsumerBinding;
import com.auraboot.framework.decision.rule.RuleEvaluationContext;
import com.auraboot.framework.decision.rule.RuleEvaluationService;
import com.auraboot.framework.decision.rule.RuleEvaluationTrace;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.expression.Expression;
import org.springframework.expression.ExpressionParser;
import org.springframework.expression.spel.standard.SpelExpressionParser;
import org.springframework.expression.spel.support.SimpleEvaluationContext;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import com.auraboot.framework.common.constant.StatusConstants;

/**
 * Automation Trigger Service Implementation
 *
 * @author AuraBoot Team
 * @since 2.2.0
 */
@Slf4j
@Service
public class AutomationTriggerServiceImpl implements AutomationTriggerService {

    private final com.auraboot.framework.permission.service.HumanActorContext actors;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.automation.EmployeeHandoffFailures handoffFailures;

    private final AutomationMapper automationMapper;
    private final AutomationLogMapper automationLogMapper;
    private final ObjectProvider<AutomationWorkflowRuntime> automationProcessRuntimeProvider;

    /**
     * Optional DecisionRuntime integration (M4): when an automation's trigger_config has a
     * decisionRef, the referenced decision is evaluated before the SpEL condition and injected as a
     * {@code #decision} variable. Field injection (not constructor) keeps the existing constructor +
     * unit tests unchanged; null when the decision module/bean is absent.
     */
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.decision.service.DecisionEvaluationService decisionEvaluationService;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private RuleEvaluationService ruleEvaluationService;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private io.micrometer.tracing.Tracer tracer;

    private final ExpressionParser spelParser = new SpelExpressionParser();

    /** Max concurrent executions per automation rule (prevents thread pool exhaustion from batch events) */
    private static final int MAX_CONCURRENT_PER_RULE = 10;
    /** Max entries in concurrency map before cleanup */
    private static final int MAX_CONCURRENCY_MAP_SIZE = 500;
    private final ConcurrentHashMap<String, Semaphore> concurrencyLimits = new ConcurrentHashMap<>();


    public AutomationTriggerServiceImpl(
            AutomationMapper automationMapper,
            AutomationLogMapper automationLogMapper,
            ObjectProvider<AutomationWorkflowRuntime> automationProcessRuntimeProvider,
            com.auraboot.framework.permission.service.HumanActorContext actors) {
        this.actors = actors;
        this.automationMapper = automationMapper;
        this.automationLogMapper = automationLogMapper;
        this.automationProcessRuntimeProvider = automationProcessRuntimeProvider;
    }

    /** Event fan-out requires a source tenant; losing context must never become global delivery. */
    private List<Automation> findAutomationsForTrigger(String modelCode, String triggerType) {
        Long tenant = MetaContext.exists() ? MetaContext.getCurrentTenantId() : null;
        if (tenant == null || tenant <= 0) throw unavailableActor();
        // Explicit SQL binding also holds when a trusted caller has a tenant-filter bypass.
        return automationMapper.findEnabledByModelCodeAndTriggerType(tenant, modelCode, triggerType);
    }

    @Override
    @Async("eventTaskExecutor")
    public void onRecordCreate(String modelCode, String recordPid, Map<String, Object> recordData) {
        processCreate(modelCode, recordPid, recordData);
    }

    @Override
    public void onEmployeeRecordCreate(String modelCode, String recordPid, Map<String, Object> recordData) {
        if (EmployeeAuditScope.current() == null) throw unavailableActor();
        processCreate(modelCode, recordPid, recordData);
    }

    private void processCreate(String modelCode, String recordPid, Map<String, Object> recordData) {
        log.debug("Record create event: modelCode={}, recordPid={}", modelCode, recordPid);

        List<Automation> automations = findAutomationsForTrigger(
                modelCode, "on_record_create");

        for (Automation automation : automations) {
            try {
                Map<String, Object> payload = new HashMap<>();
                if (!EmployeeAuditScope.matches(automation, recordPid)) continue;
                payload.put("event", "create");
                payload.put("record", recordData);

                Map<String, Object> matchedPayload = buildMatchedTriggerPayload(automation, payload);
                if (matchedPayload != null) {
                    executeAutomationAsync(automation, recordPid, matchedPayload);
                }
            } catch (Exception e) {
                log.error("Error processing automation {} for record create: {}",
                        automation.getPid(), e.getMessage(), e);
            }
        }
    }

    @Override
    @Async("eventTaskExecutor")
    public void onRecordUpdate(String modelCode, String recordPid,
                               Map<String, Object> beforeData, Map<String, Object> afterData) {
        log.debug("Record update event: modelCode={}", modelCode);

        List<Automation> automations = findAutomationsForTrigger(
                modelCode, "on_record_update");

        for (Automation automation : automations) {
            try {
                TriggerConfig config = automation.getTriggerConfig();
                List<String> watchFields = config != null ? config.getWatchFields() : null;

                // Check if watched fields changed
                if (watchFields != null && !watchFields.isEmpty()) {
                    boolean hasChange = watchFields.stream()
                            .anyMatch(field -> !Objects.equals(
                                    beforeData.get(field), afterData.get(field)));
                    if (!hasChange) {
                        continue;
                    }
                }

                Map<String, Object> payload = new HashMap<>();
                payload.put("event", "update");
                payload.put("before", beforeData);
                payload.put("after", afterData);
                payload.put("record", afterData);

                Map<String, Object> matchedPayload = buildMatchedTriggerPayload(automation, payload);
                if (matchedPayload != null) {
                    executeAutomationAsync(automation, recordPid, matchedPayload);
                }
            } catch (Exception e) {
                log.error("Error processing automation {} for record update: {}",
                        automation.getPid(), e.getMessage(), e);
            }
        }
    }

    @Override
    @Async("eventTaskExecutor")
    public void onFieldChange(String modelCode, String recordPid,
                              String fieldCode, Object oldValue, Object newValue) {
        log.debug("Field change event: modelCode={}, recordPid={}, field={}",
                modelCode, recordPid, fieldCode);

        List<Automation> automations = findAutomationsForTrigger(
                modelCode, "on_field_change");

        for (Automation automation : automations) {
            try {
                TriggerConfig config = automation.getTriggerConfig();
                if (config == null) continue;

                // Check if this is the watched field
                if (!fieldCode.equals(config.getFieldCode())) {
                    continue;
                }

                // Check from/to value constraints
                if (config.getFromValue() != null && !config.getFromValue().equals(oldValue)) {
                    continue;
                }
                if (config.getToValue() != null && !config.getToValue().equals(newValue)) {
                    continue;
                }

                Map<String, Object> payload = new HashMap<>();
                payload.put("event", "field_change");
                payload.put("fieldCode", fieldCode);
                payload.put("oldValue", oldValue);
                payload.put("newValue", newValue);

                Map<String, Object> matchedPayload = buildMatchedTriggerPayload(automation, payload);
                if (matchedPayload != null) {
                    executeAutomationAsync(automation, recordPid, matchedPayload);
                }
            } catch (Exception e) {
                log.error("Error processing automation {} for field change: {}",
                        automation.getPid(), e.getMessage(), e);
            }
        }
    }

    @Override
    @Async("eventTaskExecutor")
    public void onStateChange(String modelCode, String recordPid, String fromState, String toState) {
        log.debug("State change event: modelCode={}", modelCode);

        List<Automation> automations = findAutomationsForTrigger(
                modelCode, "on_state_change");

        for (Automation automation : automations) {
            try {
                TriggerConfig config = automation.getTriggerConfig();
                if (config == null) continue;

                // Check from/to state constraints
                if (config.getFromStates() != null && !config.getFromStates().isEmpty()) {
                    if (!config.getFromStates().contains(fromState)) {
                        continue;
                    }
                }
                if (config.getToStates() != null && !config.getToStates().isEmpty()) {
                    if (!config.getToStates().contains(toState)) {
                        continue;
                    }
                }

                Map<String, Object> payload = new HashMap<>();
                payload.put("event", "state_change");
                payload.put("fromState", fromState);
                payload.put("toState", toState);

                Map<String, Object> matchedPayload = buildMatchedTriggerPayload(automation, payload);
                if (matchedPayload != null) {
                    executeAutomationAsync(automation, recordPid, matchedPayload);
                }
            } catch (Exception e) {
                log.error("Error processing automation {} for state change: {}",
                        automation.getPid(), e.getMessage(), e);
            }
        }
    }

    @Override
    @Async("eventTaskExecutor")
    public void onBpmEvent(String eventType, String processKey, String instanceId, Map<String, Object> payload) {
        log.debug("workflow event: eventType={}, processKey={}, instanceId={}", eventType, processKey, instanceId);

        // SmartEngine task events can carry "processKey:version"; automation rules store the bare process key.
        String automationModelCode = normalizeBpmProcessKey(processKey);
        List<Automation> automations = findAutomationsForTrigger(
                automationModelCode, "on_workflow_event");

        for (Automation automation : automations) {
            try {
                TriggerConfig config = automation.getTriggerConfig();

                // Filter by event types if configured
                if (config != null && config.getEventTypes() != null && !config.getEventTypes().isEmpty()) {
                    if (!config.getEventTypes().contains(eventType)) {
                        continue;
                    }
                }

                Map<String, Object> triggerPayload = new HashMap<>();
                triggerPayload.put("event", "workflow_event");
                triggerPayload.put("eventType", eventType);
                triggerPayload.put("processKey", processKey);
                triggerPayload.put("instanceId", instanceId);
                if (payload != null) {
                    triggerPayload.putAll(payload);
                }

                Map<String, Object> matchedPayload = buildMatchedTriggerPayload(automation, triggerPayload);
                if (matchedPayload != null) {
                    executeAutomationAsync(automation, instanceId, matchedPayload);
                }
            } catch (Exception e) {
                log.error("Error processing automation {} for workflow event: {}",
                        automation.getPid(), e.getMessage(), e);
            }
        }
    }

    private String normalizeBpmProcessKey(String processKey) {
        if (processKey == null) {
            return null;
        }
        int versionSeparator = processKey.indexOf(':');
        if (versionSeparator <= 0) {
            return processKey;
        }
        return processKey.substring(0, versionSeparator);
    }

    @Override
    public void onExternalEvent(String sourceCode, String eventType, String eventId,
                                String subject, Map<String, Object> payload) {
        List<Automation> automations = findAutomationsForTrigger(
                sourceCode, "external_event");
        for (Automation automation : automations) {
            TriggerConfig config = automation.getTriggerConfig();
            if (config != null && config.getEventTypes() != null && !config.getEventTypes().isEmpty()
                    && !config.getEventTypes().contains(eventType)) {
                continue;
            }
            Map<String, Object> triggerPayload = new LinkedHashMap<>();
            triggerPayload.put("event", "external_event");
            triggerPayload.put("eventType", eventType);
            triggerPayload.put("eventId", eventId);
            triggerPayload.put("sourceCode", sourceCode);
            String requestId = org.slf4j.MDC.get("requestId");
            if (requestId != null && !requestId.isBlank()) {
                triggerPayload.put("requestId", requestId);
            }
            triggerPayload.put("subject", subject);
            triggerPayload.put("data", payload);
            Map<String, Object> matchedPayload = buildMatchedTriggerPayload(automation, triggerPayload);
            if (matchedPayload != null) {
                executeAutomationAsync(automation, eventId, matchedPayload);
            }
        }
    }

    @Override
    @Transactional
    public AutomationLog executeAutomation(Automation automation, String recordPid,
                                           Map<String, Object> triggerPayload) {
        log.info("Executing automation: pid={}", automation.getPid());

        Long tenantId = automation.getTenantId();
        if (tenantId == null || tenantId <= 0
                || MetaContext.exists() && !tenantId.equals(MetaContext.getCurrentTenantId())) {
            throw unavailableActor();
        }
        if (EmployeeAuditScope.verify(automation, recordPid)) {
            return executeAsCurrentActor(automation, recordPid, triggerPayload, tenantId, true);
        }
        boolean hasHumanIdentity = MetaContext.exists()
                && (MetaContext.getCurrentUserId() != null || MetaContext.getCurrentUserPid() != null
                    || MetaContext.getCurrentMemberId() != null);
        Long userId = null;
        Long memberId = null;
        String userPid = automation.getCreatedBy();
        if (hasHumanIdentity) {
            userId = MetaContext.getCurrentUserId();
            memberId = MetaContext.getCurrentMemberId();
            userPid = MetaContext.getCurrentUserPid();
            if (userId == null || userId <= 0 || memberId == null || memberId <= 0
                    || !StringUtils.hasText(userPid)) throw unavailableActor();
        } else if (!StringUtils.hasText(userPid)) {
            throw unavailableActor();
        }
        // A partial caller must never change identity to the creator. Both valid sources reload
        // live membership/roles and restore all caller authority, even when establishment fails.
        return actors.call(tenantId, userId, userPid, memberId,
                () -> executeAsCurrentActor(automation, recordPid, triggerPayload, tenantId, false));
    }

    private org.springframework.security.access.AccessDeniedException unavailableActor() {
        return new org.springframework.security.access.AccessDeniedException(
                "AUTOMATION_ACTOR_UNAVAILABLE: a matching tenant and complete current actor are required");
    }

    private AutomationLog executeAsCurrentActor(Automation automation, String recordPid,
                                                Map<String, Object> triggerPayload, Long tenantId, boolean allowRetry) {
        var capabilityPreflight = automationProcessRuntimeProvider.getIfAvailable();
        if (capabilityPreflight != null) capabilityPreflight.assertCapabilities(automation);
        Map<String, Object> executionPayload = prepareExecutionTriggerPayload(automation, triggerPayload);

        // Create log entry
        AutomationLog logEntry = new AutomationLog();
        logEntry.setPid(UniqueIdGenerator.generate());
        logEntry.setTenantId(tenantId);
        logEntry.setAutomationId(automation.getPid());
        logEntry.setTriggerType(automation.getTriggerType());
        logEntry.setTriggerRecordPid(recordPid);
        logEntry.setTriggerPayload(executionPayload);
        logEntry.setStatus(StatusConstants.RUNNING);
        logEntry.setStartedAt(Instant.now());
        logEntry.setCreatedAt(Instant.now());

        automationLogMapper.insertLog(logEntry);

        // T2: every automation runs on SmartEngine. The compiler synthesizes a linear flow
        // from triggerType + actions[] when there is no visual flowConfig, so the flat
        // sequential executor has been removed.
        boolean aborted = false;
        List<ActionResult> actionResults = List.of();
        try {
            // Pass the log id through so AutomationActionAccessorImpl can persist
            // per-node execution rows linked to this run (G5 runtime overlay).
            var runtime = requireAutomationWorkflowRuntime();
            actionResults = EmployeeAuditScope.current() != null && EmployeeAuditScope.handoff(automation)
                    ? runtime.runEmployeeHandoff(automation, recordPid, executionPayload, logEntry.getId())
                    : runtime.run(automation, recordPid, executionPayload, logEntry.getId());
            logEntry.setStatus(StatusConstants.SUCCESS);
        } catch (AutomationWorkflowRuntime.AutomationWorkflowRunException e) {
            aborted = EmployeeAuditScope.retryable(automation, e);
            // Partial results belong to a rolled-back transaction, not committed receipts.
            actionResults = EmployeeAuditScope.current() == null ? e.getActionResults() : List.of();
            log.error("Automation run failed: pid={}, error={}",
                    automation.getPid(), e.getMessage(), e);
            logEntry.setStatus(StatusConstants.FAILED);
            logEntry.setErrorMessage(failureMessage(e));
        } catch (Exception e) {
            log.error("Automation run failed: pid={}, error={}",
                    automation.getPid(), e.getMessage(), e);
            logEntry.setStatus(StatusConstants.FAILED);
            logEntry.setErrorMessage(e.getMessage());
        }
        logEntry.setActionResults(actionResults);
        logEntry.setCompletedAt(Instant.now());
        automationLogMapper.updateStatus(logEntry);
        if (aborted && allowRetry) {
            // Re-enter the proxied REQUIRES_NEW workflow with its own log and fresh actor check.
            EmployeeAuditScope.verify(automation, recordPid);
            return executeAsCurrentActor(automation, recordPid, triggerPayload, tenantId, false);
        }
        if (aborted && handoffFailures != null) handoffFailures.record(automation, logEntry);
        automationMapper.updateTriggerStats(automation.getPid());
        return logEntry;
    }

    private String failureMessage(Throwable failure) {
        String message = failure.getMessage();
        Throwable root = failure;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        String rootMessage = root.getMessage();
        if (rootMessage == null || rootMessage.isBlank() || rootMessage.equals(message)) {
            return message;
        }
        return message + ": " + rootMessage;
    }

    private AutomationWorkflowRuntime requireAutomationWorkflowRuntime() {
        AutomationWorkflowRuntime runtime = automationProcessRuntimeProvider.getIfAvailable();
        if (runtime == null) {
            throw new IllegalStateException("BPM application capability is required to execute automations");
        }
        return runtime;
    }

    @Override
    public boolean evaluateCondition(String condition, Map<String, Object> context) {
        if (!StringUtils.hasText(condition)) {
            return true;
        }

        // Delegate safety checks (length + dangerous pattern) to the shared guard
        if (!SpelSafetyGuard.isSafe(condition)) {
            // Previously a silent skip — surface it so a mis-authored / blocked condition is
            // diagnosable instead of an automation silently never firing for no visible reason.
            log.warn("Automation condition rejected by SpEL safety guard, treating as not-matched: '{}'", condition);
            return false;
        }

        try {
            Expression expression = spelParser.parseExpression(condition);
            SimpleEvaluationContext evalContext = SimpleEvaluationContext.forReadOnlyDataBinding().build();

            // Add context variables
            for (Map.Entry<String, Object> entry : context.entrySet()) {
                evalContext.setVariable(entry.getKey(), entry.getValue());
            }

            Boolean result = expression.getValue(evalContext, Boolean.class);
            return Boolean.TRUE.equals(result);

        } catch (Exception e) {
            log.warn("Failed to evaluate condition '{}': {}", condition, e.getMessage());
            return false;
        }
    }

    // ==================== Private Helper Methods ====================

    private void executeAutomationAsync(Automation automation, String recordPid,
                                        Map<String, Object> triggerPayload) {
        // Evict stale entries when map grows too large.
        // Use computeIfPresent to atomically check-and-remove only fully-available semaphores.
        if (concurrencyLimits.size() > MAX_CONCURRENCY_MAP_SIZE) {
            for (String key : List.copyOf(concurrencyLimits.keySet())) {
                concurrencyLimits.computeIfPresent(key, (k, sem) ->
                        sem.availablePermits() == MAX_CONCURRENT_PER_RULE ? null : sem);
            }
        }

        // Concurrency limit: prevent thread pool exhaustion from batch events
        Semaphore semaphore = concurrencyLimits.computeIfAbsent(
                automation.getPid(), k -> new Semaphore(MAX_CONCURRENT_PER_RULE));
        if (!semaphore.tryAcquire()) {
            log.warn("Automation {} concurrency limit reached ({}), skipping execution",
                    automation.getPid(), MAX_CONCURRENT_PER_RULE);
            return;
        }

        try {
            executeAutomation(automation, recordPid, triggerPayload);
        } catch (Exception e) {
            // This catch handles infrastructure failures (e.g. DB unavailable)
            // that prevent executeAutomation from recording its own FAILED status.
            // Business-level failures are already handled inside executeAutomation().
            log.error("Automation infrastructure failure (log status may not be recorded): pid={}, failureType={}",
                    automation.getPid(), e.getClass().getSimpleName());
        } finally {
            semaphore.release();
        }
    }

    private Map<String, Object> buildMatchedTriggerPayload(Automation automation, Map<String, Object> payload) {
        String condition = automation.getTriggerCondition();
        Map<String, Object> enrichedPayload = withDecision(automation, payload);
        return evaluateCondition(condition, enrichedPayload) ? enrichedPayload : null;
    }

    private Map<String, Object> prepareExecutionTriggerPayload(Automation automation, Map<String, Object> payload) {
        Map<String, Object> enriched = payload != null && payload.get("decision") instanceof Map<?, ?>
                ? payload : withDecision(automation, payload);
        Map<String, Object> execution = new java.util.LinkedHashMap<>(enriched != null ? enriched : Map.of());
        // Correlation is observation metadata, never a caller-supplied business variable.
        execution.remove("runtimeTraceId");
        String runtimeTraceId = com.auraboot.framework.observability.TraceCorrelation.traceId(tracer);
        if (StringUtils.hasText(runtimeTraceId)) {
            execution.put("runtimeTraceId", runtimeTraceId);
        }
        return execution;
    }

    /**
     * M4 — if the automation's trigger_config references a DecisionRuntime decision, evaluate it
     * against the event record and inject the result as a {@code #decision} variable for the SpEL
     * condition. Returns the payload unchanged when there is no decisionRef (or the decision module
     * is absent). Package-private for unit testing.
     *
     * <p>A decision-evaluation failure degrades to {@code #decision.matched = false} with an error
     * marker (rather than crashing automation dispatch) — the trigger condition can react, and the
     * failure is logged (intentional controlled degradation, not a silent swallow).
     */
    Map<String, Object> withDecision(Automation automation, Map<String, Object> payload) {
        TriggerConfig cfg = automation.getTriggerConfig();
        if (cfg == null) {
            return payload;
        }
        RuleConsumerBinding ruleBinding = cfg.getRuleBinding();
        if (ruleEvaluationService != null
                && ruleBinding != null
                && ruleBinding.active()
                && ruleBinding.bindingKind() == RuleBindingKind.DECISION_REF
                && ruleBinding.decisionBinding() != null) {
            return withRuleDecisionBinding(automation, payload, ruleBinding.decisionBinding());
        }
        if (decisionEvaluationService == null || !StringUtils.hasText(cfg.getDecisionRef())) {
            return payload;
        }
        Map<String, Object> enriched = new java.util.HashMap<>(payload != null ? payload : Map.of());
        try {
            com.auraboot.framework.decision.dto.DrtEvaluateRequest req =
                    new com.auraboot.framework.decision.dto.DrtEvaluateRequest();
            req.setDecisionCode(cfg.getDecisionRef());
            if (StringUtils.hasText(cfg.getDecisionBinding())) {
                req.setBinding(com.auraboot.framework.decision.model.VersionBinding.valueOf(cfg.getDecisionBinding()));
            }
            // the record's field data is the trigger payload's "record" entry (data/scheduled triggers
            // wrap the record under that key); fall back to the whole payload. The decision AST reads
            // record.data.<field>, so the record's fields must sit at record.data.
            Object recordData = payload != null ? payload.get("record") : null;
            Map<String, Object> data = recordData instanceof Map<?, ?> m
                    ? castMap(m) : (payload != null ? payload : Map.of());
            req.setContext(Map.of("record", Map.of("data", data)));
            com.auraboot.framework.decision.model.DecisionResult result = decisionEvaluationService.evaluate(req);
            enriched.put("decision", Map.of(
                    "decisionCode", cfg.getDecisionRef(),
                    "matched", result.matched(),
                    "status", result.status().name(),
                    "outputs", result.outputs() != null ? result.outputs() : Map.of()));
        } catch (RuntimeException e) {
            log.warn("Decision '{}' evaluation failed for automation {}: {}",
                    cfg.getDecisionRef(), automation.getId(), e.getMessage());
            enriched.put("decision", Map.of("decisionCode", cfg.getDecisionRef(),
                    "matched", false, "status", "ERROR", "error",
                    e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage(), "outputs", Map.of()));
        }
        return enriched;
    }

    private Map<String, Object> withRuleDecisionBinding(
            Automation automation,
            Map<String, Object> payload,
            DecisionBinding binding) {
        Map<String, Object> enriched = new java.util.HashMap<>(payload != null ? payload : Map.of());
        try {
            RuleEvaluationTrace trace = ruleEvaluationService.evaluateDecisionBinding(
                    binding,
                    buildRuleEvaluationContext(automation, payload));
            enriched.put("decision", Map.of(
                    "decisionCode", binding.decisionCode() == null ? "" : binding.decisionCode(),
                    "matched", trace.matched(),
                    "status", trace.decisionStatus() == null ? "UNKNOWN" : trace.decisionStatus().name(),
                    "outputs", trace.outputSnapshot(),
                    "traceId", trace.traceId() == null ? "" : trace.traceId(),
                    "fallbackApplied", trace.fallbackApplied()));
        } catch (RuntimeException e) {
            log.warn("Rule binding decision '{}' evaluation failed for automation {}: {}",
                    binding.decisionCode(), automation.getId(), e.getMessage());
            enriched.put("decision", Map.of("decisionCode", binding.decisionCode() == null ? "" : binding.decisionCode(),
                    "matched", false, "status", "ERROR", "error",
                    e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage(), "outputs", Map.of()));
        }
        return enriched;
    }

    private RuleEvaluationContext buildRuleEvaluationContext(Automation automation, Map<String, Object> payload) {
        Map<Scope, Map<String, Object>> scopes = new EnumMap<>(Scope.class);
        TriggerConfig cfg = automation != null ? automation.getTriggerConfig() : null;
        Object recordData = payload != null ? payload.get("record") : null;
        Map<String, Object> data = recordData instanceof Map<?, ?> m
                ? castMap(m) : (payload != null ? payload : Map.of());
        Map<String, Object> recordScope = new LinkedHashMap<>();
        recordScope.put("data", data);
        String modelCode = automationModelCode(automation, cfg);
        if (StringUtils.hasText(modelCode)) {
            recordScope.put("modelCode", modelCode);
        }
        scopes.put(Scope.RECORD, recordScope);
        if (payload != null && payload.get("before") instanceof Map<?, ?> before) {
            scopes.put(Scope.BEFORE, castMap(before));
        }
        if (payload != null && payload.get("after") instanceof Map<?, ?> after) {
            scopes.put(Scope.AFTER, castMap(after));
        }
        if (payload != null && payload.get("event") != null) {
            scopes.put(Scope.EVENT, Map.of("type", payload.get("event")));
        }
        if (payload != null && payload.get("meta") instanceof Map<?, ?> meta) {
            scopes.put(Scope.META, castMap(meta));
        }
        return new RuleEvaluationContext(
                scopes,
                "AUTOMATION",
                automation == null ? null
                        : (automation.getPid() != null ? automation.getPid() : String.valueOf(automation.getId())),
                "trigger",
                null,
                null,
                null);
    }

    private String automationModelCode(Automation automation, TriggerConfig cfg) {
        if (automation != null && StringUtils.hasText(automation.getModelCode())) {
            return automation.getModelCode();
        }
        if (cfg != null && StringUtils.hasText(cfg.getModelCode())) {
            return cfg.getModelCode();
        }
        return null;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castMap(Map<?, ?> m) {
        return (Map<String, Object>) m;
    }

}

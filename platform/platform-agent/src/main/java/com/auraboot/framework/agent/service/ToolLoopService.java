package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.BusinessIntentFrame;
import com.auraboot.framework.agent.authorization.BlastRadius;
import com.auraboot.framework.agent.authorization.EffectClass;
import com.auraboot.framework.agent.authorization.RuntimeAuthorizationService;
import com.auraboot.framework.agent.observability.AgentRuntimeObservabilityService;
import com.auraboot.framework.agent.provider.ProviderExecutionResult;
import com.auraboot.framework.agent.provider.ToolProviderRegistry;
import com.auraboot.framework.agent.runtime.AgentErrorFrame;
import com.auraboot.framework.agent.runtime.DurableToolExecutionClaim;
import com.auraboot.framework.agent.runtime.DurableToolExecutionLedger;
import com.auraboot.framework.agent.runtime.DurableToolExecutionRecord;
import com.auraboot.framework.agent.runtime.DurableToolExecutionRequest;
import com.auraboot.framework.agent.runtime.DurableToolExecutionStatus;
import com.auraboot.framework.agent.runtime.policy.RiskScale;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.agent.trace.SpanContext;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.aurabot.skill.SkillRequest;
import com.auraboot.framework.aurabot.skill.SkillResult;
import com.auraboot.framework.aurabot.skill.error.SkillSpiException;
import com.auraboot.framework.aurabot.skill.provider.SkillToolExecutor;
import com.auraboot.framework.common.util.LogSanitizer;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import com.auraboot.framework.meta.dto.NamedQueryTestRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.CommandExecutor;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.*;
import java.util.stream.Collectors;

/**
 * ACP Kernel: ToolExecutor service.
 *
 * Extracted from AgentRunService — handles all tool execution dispatch:
 * dsl_command, dsl_query, api_call, llm_native.
 *
 * Entry adapters must call {@link #executeToolCall(Long, String, String, String, String, Map, List, TraceContext)}
 * (saved approved provider steps use {@link #executeApprovedToolCall})
 * or {@link #confirmAuraBotSkill(Long, String, String, String, String, Map, List, String, TraceContext)}
 * so authorization, effects, actions, result contracts, and traces stay in one
 * runtime path.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ToolLoopService {

    private static final int MAX_HALLUCINATION_COUNT = 3;
    /** Openings that asked a question rather than requested a change. */
    private static final Set<String> READ_ONLY_OPENINGS =
            Set.of("query", "analyze", "summarize", "compare", "explain", "report", "recommend");
    private static final Set<String> WRITE_OPERATION_KINDS =
            Set.of("create", "update", "delete", "transition", "state_transition");
    private static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {};

    @Autowired
    private AgentWorkbookExport workbooks;
    @Autowired
    private ModelWorkbookExport modelWorkbooks;
    private final ActionRecorder actionRecorder;
    private final AgentApprovalGateService approvalGate;
    private final ToolAclChecker toolAclChecker;
    private final AiTraceService aiTraceService;
    private final DynamicDataMapper dynamicDataMapper;
    private final CommandExecutor commandExecutor;
    private final NamedQueryService namedQueryService;
    private final ObjectMapper objectMapper;
    private final ToolProviderRegistry toolProviderRegistry;
    private final ResultContractEmitter resultContractEmitter;
    private final RuntimeAuthorizationService runtimeAuthorizationService;

    @Autowired(required = false)
    private SkillToolExecutor skillToolExecutor;

    @Autowired(required = false)
    private AgentRuntimeObservabilityService observabilityService;

    @Autowired(required = false)
    private AgentObservationService agentObservationService;

    @Autowired(required = false)
    private DurableToolExecutionLedger durableToolExecutionLedger;

    /**
     * Execute a tool call within an agent run.
     * This is the main entry point — dispatches to the appropriate executor based on tool type.
     *
     * <p>Transaction: {@code NOT_SUPPORTED}. The outer agent-loop / approval-gate
     * pipeline does not own a transaction — tool execution is composed of many
     * independent SQL operations (CommandExecutor, NamedQuery, ActionRecorder,
     * tool stats, hallucination counters) each of which manages its own boundary.
     * Wrapping the whole dispatch in {@code REQUIRES_NEW} previously caused
     * {@code UnexpectedRollbackException} when an inner write threw and the
     * tool-loop's top-level {@code catch (Exception)} swallowed the error to
     * surface a structured "Error: ..." string back to the LLM — the swallowed
     * RuntimeException had already marked the {@code REQUIRES_NEW} tx
     * rollback-only, so the surrounding commit attempt failed.
     *
     * <p>Per AGENTS.md red line #8 ("禁自愈 / Retry / Fallback / catch(Exception)"),
     * the canonical resolution is to drop the enclosing transaction rather than
     * swallow inside one — auxiliary operations stay {@code NOT_SUPPORTED} and
     * commit independently, while a real DB error from CommandExecutor surfaces
     * via that nested service's own transaction (which rolls back as expected).
     *
     * <p>Stateless contract: callable from concurrent threads. Verified by
     * code inspection — no static mutable state, no instance-level mutation;
     * all per-call state lives on the stack or in tenant-scoped DB rows.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public String executeToolCall(Long tenantId, String runPid, String taskPid, String agentCode,
                                   String toolName, Map<String, Object> input,
                                   List<AgentToolDefinition> tools, TraceContext traceCtx) {
        BusinessIntentFrame bif = BifContext.getCurrentBif();
        return executeToolCall(tenantId, runPid, taskPid, agentCode, toolName, input, tools, traceCtx,
                bif != null ? bif.getProfileId() : null, bif != null ? bif.getChannel() : null);
    }

    /** Execute under the caller's resolved ACL scope; intent inference cannot replace it. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public String executeToolCall(Long tenantId, String runPid, String taskPid, String agentCode,
                                   String toolName, Map<String, Object> input,
                                   List<AgentToolDefinition> tools, TraceContext traceCtx,
                                   String profileId, String channel) {
        return executeScopedToolCall(tenantId, runPid, taskPid, agentCode, toolName, input,
                tools, traceCtx, profileId, channel, null);
    }

    /** Recheck current authority before consuming one exact persisted tool approval. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public String executeApprovedToolCall(Long tenantId, String runPid, String taskPid, String agentCode,
                                          String toolName, Map<String, Object> input,
                                          List<AgentToolDefinition> tools, TraceContext traceCtx,
                                          String approvalPid) {
        if (approvalPid == null || approvalPid.isBlank()) {
            throw new IllegalArgumentException("An exact approval PID is required for a resumed tool");
        }
        BusinessIntentFrame bif = BifContext.getCurrentBif();
        return executeScopedToolCall(tenantId, runPid, taskPid, agentCode, toolName, input, tools,
                traceCtx, bif != null ? bif.getProfileId() : null,
                bif != null ? bif.getChannel() : null, approvalPid);
    }

    private String executeScopedToolCall(Long tenantId, String runPid, String taskPid, String agentCode,
                                         String toolName, Map<String, Object> input,
                                         List<AgentToolDefinition> tools, TraceContext traceCtx,
                                         String profileId, String channel, String expectedApprovalPid) {
        StepContext.setRunPid(runPid);
        StepContext.setAgentCode(agentCode);
        try {
            return executeToolCallInternal(tenantId, runPid, taskPid, agentCode, toolName, input,
                    tools, traceCtx, profileId, channel, expectedApprovalPid);
        } finally {
            StepContext.clearRunPid();
            StepContext.clearAgentCode();
        }
    }


    /**
     * Notices when a run that was asked a question starts changing things.
     *
     * <p>The intent frame is recomputed every turn, so nothing was left to
     * compare a later step against and the question "is this still the job we
     * were asked to do" could not be asked at all. The opening intent is carried
     * for the run, and a write executed under a read-only opening is recorded.
     *
     * <p>Deliberately an observation, not a block. A run legitimately touches
     * several objects, and refusing a step on a signal nobody has measured yet
     * would break real work to prevent a hypothesis. Recording it first is what
     * makes it possible to know whether blocking would ever be right — and it
     * lands as an {@code alert_} event, which the online quality judge already
     * consumes. The chat path does not need this: a read-only turn there gets a
     * capability ceiling that refuses writes outright.
     */
    private void noteGoalDrift(Long tenantId, String runPid, String agentCode,
                               AgentToolDefinition toolDef, String toolName) {
        if (agentObservationService == null || toolDef == null) {
            return;
        }
        String opening = StepContext.getOpeningIntent();
        if (opening == null || !READ_ONLY_OPENINGS.contains(opening.toLowerCase(Locale.ROOT))) {
            return;
        }
        String kind = toolDef.getOperationKind();
        if (kind == null || !WRITE_OPERATION_KINDS.contains(kind.toLowerCase(Locale.ROOT))) {
            return;
        }
        try {
            agentObservationService.publish(tenantId, "alert_goal_drift", agentCode, null, runPid,
                    Map.of("openingIntent", opening,
                           "tool", toolName == null ? "" : toolName,
                           "operationKind", kind));
        } catch (Exception e) {
            // Observability must never be the reason a turn fails.
            log.debug("Could not record goal-drift observation for run {}: {}", runPid, e.getMessage());
        }
    }

    java.util.function.Predicate<String> discoveryFilter(long tenantId, String profile, String channel) {
        return toolAclChecker.discoveryFilter(tenantId, profile, channel);
    }

    private String executeToolCallInternal(Long tenantId, String runPid, String taskPid, String agentCode,
                                            String toolName, Map<String, Object> input,
                                            List<AgentToolDefinition> tools, TraceContext traceCtx,
                                            String profileId, String channel, String expectedApprovalPid) {
        AgentToolDefinition toolDef = tools.stream()
                .filter(t -> t.getName().equals(toolName))
                .findFirst().orElse(null);

        if (toolDef == null) {
            incrementMisuseCount(tenantId, toolName);
            incrementHallucinationCount(runPid);
            int hallucinationCount = getHallucinationCount(runPid);
            if (hallucinationCount >= MAX_HALLUCINATION_COUNT) {
                log.error("Hallucination circuit breaker triggered: run={}, tool={}, count={}",
                        runPid, toolName, hallucinationCount);
                throw new RuntimeException("Circuit breaker: Agent hallucinated " + hallucinationCount
                        + " non-existent tools. Terminating run.");
            }
            return "Error: Unknown tool '" + toolName + "'. Available tools: " +
                    tools.stream().map(AgentToolDefinition::getName).limit(10).collect(Collectors.joining(", "));
        }

        // ACP §5.5 — Tool ACL 5-dim pre-check. Runs BEFORE approval gate
        // because ACL is about "may this tuple invoke this tool at all"; if
        // ACL denies, there's nothing for a human to approve. Fail-secure:
        // no rule match → deny. The caller supplies the resolved profile/channel;
        // run_kind defaults to 'interactive' for the tool-loop path.
        noteGoalDrift(tenantId, runPid, agentCode, toolDef, toolName);

        String runKind   = "interactive";
        ToolAclChecker.Decision acl = toolAclChecker.check(tenantId, profileId, channel, runKind, toolName);
        if (!acl.isAllowed()) {
            String reason = acl.getReason() == null ? "denied_by_tool_acl" : acl.getReason();
            log.info("Tool ACL deny: tenant={} profile={} channel={} run_kind={} tool={} → {}",
                    tenantId, profileId, channel, runKind, toolName, reason);
            return toolAccessDenied(toolName, input);
        }

        String validationFailure = ToolInputContract.validate(toolDef.getInputSchema(), input, objectMapper);
        if (validationFailure != null) {
            return toJsonResult(Map.of("success", false, "errorCode", "invalid_tool_input", "error", validationFailure));
        }

        RuntimeAuthorizationService.IncrementalAuthorization authorization =
                runtimeAuthorizationService.authorizeIncremental(buildToolCallIntent(
                        tenantId, runPid, toolName, toolDef, input));
        if (!authorization.granted()) {
            String reason = authorization.rejectedReason() == null
                    ? "denied_by_runtime_authorization"
                    : authorization.rejectedReason();
            log.info("Runtime authorization deny: tenant={} run={} tool={} reason={} by={}",
                    tenantId, runPid, toolName, reason, authorization.rejectedBy());
            return "Error: Runtime authorization denied for tool '" + toolName + "': " + reason;
        }
        if (authorization.requireApproval()
                && expectedApprovalPid == null
                && authorization.approvalRequestId() != null
                && !authorization.approvalRequestId().isBlank()) {
            String approvalPid = authorization.approvalRequestId() == null
                    ? ""
                    : authorization.approvalRequestId();
            return toJsonResult(Map.of(
                    "success", false,
                    "approvalRequired", true,
                    "approvalPid", approvalPid,
                    "message", "Runtime authorization requires human approval."));
        }

        // BIF-risk-aware approval: force approval when current-turn BIF says risk ≥ L3
        // AND this is a write tool (cmd_*), regardless of per-tool flag. Closes the
        // D1 Grounding → Approval Gate loop (spec §5.1 RiskEvaluator quality gate).
        boolean auraBotSkill = isAuraBotSkill(toolDef);
        boolean requiresApproval =
                expectedApprovalPid != null || toolDef.isRequiresApproval() || authorization.requireApproval();
        if (!requiresApproval) {
            com.auraboot.framework.agent.dto.BusinessIntentFrame bif = BifContext.getCurrentBif();
            if (bif != null && isHighRisk(bif.getRiskLevel()) && isWriteTool(toolName, toolDef)) {
                requiresApproval = true;
                log.info("BIF risk={} escalates tool {} to approval-required (was false)",
                        bif.getRiskLevel(), toolName);
            }
        }
        if (requiresApproval && !auraBotSkill) {
            String approvalPid = expectedApprovalPid != null
                    ? approvalGate.checkAndRequestApproval(tenantId, runPid, taskPid,
                        toolName, toolDef.getDescription(), input, true, expectedApprovalPid)
                    : approvalGate.checkAndRequestApproval(tenantId, runPid, taskPid,
                        toolName, toolDef.getDescription(), input, true);
            if (approvalPid != null) {
                return toJsonResult(Map.of(
                        "success", false,
                        "approvalRequired", true,
                        "approvalPid", approvalPid,
                        "message", "This tool requires human approval. Approval request " +
                                approvalPid + " has been created."));
            }
            // A null result now means an exact approved grant was consumed.
            // Missing policy is an explicit denial from the gate.
        }

        if (toolDef.isRequiresConfirmation() && !auraBotSkill) {
            resultContractEmitter.emitConfirmationRequired(toolName, toolDef, input, 0);
            return "Error: This tool requires user confirmation before execution. No data was changed.";
        }

        // Start trace span
        SpanContext spanCtx = null;
        try {
            spanCtx = aiTraceService.startSpan(traceCtx, null, "tool", toolName, input);
        } catch (Exception e) {
            log.debug("Failed to start span for tool {}: {}", toolName, safeExceptionMessage(e));
        }

        long startMs = System.currentTimeMillis();
        DurableToolExecutionRequest durableExecutionRequest = null;
        String durableExecutionKey = null;
        boolean durableReplay = false;
        try {
            String toolType = toolDef.getToolType();
            Set<EffectClass> effects = deriveEffects(toolName, toolDef);
            boolean workbook = AgentWorkbookExport.isWorkbook(toolType);
            boolean modelExport = ModelWorkbookExport.TYPE.equals(toolType);
            if (workbook && (runPid == null || runPid.isBlank() || !(modelExport
                    ? modelWorkbooks.allowed(tenantId, toolDef, input) : workbooks.allowed(tenantId, toolDef, input)))) {
                String denied = toolAccessDenied(toolName, input);
                recordToolExecution(toolType, false, "denied");
                try { aiTraceService.endSpan(spanCtx, denied, "error"); }
                catch (Exception traceEx) { log.debug("Failed to end workbook span: {}", safeExceptionMessage(traceEx)); }
                return denied;
            }
            if (workbook || requiresDurableExecutionBoundary(effects)) {
                if (durableToolExecutionLedger == null) {
                    String result = toJsonResult(Map.of(
                            "success", false,
                            "error", "Durable tool execution ledger is not available. No external side effect was executed."));
                    resultContractEmitter.emitProviderResult(toolName, toolDef, result,
                            System.currentTimeMillis() - startMs, false);
                    try { aiTraceService.endSpan(spanCtx, result, "error"); }
                    catch (Exception traceEx) { log.debug("Failed to end span for tool {}: {}", toolName, safeExceptionMessage(traceEx)); }
                    return result;
                }
                durableExecutionRequest = durableExecutionRequest(
                        tenantId, runPid, taskPid, agentCode, toolName, toolDef, input, effects);
                DurableToolExecutionClaim claim = durableToolExecutionLedger.claim(durableExecutionRequest);
                durableExecutionKey = claim.executionKey();
                if (!claim.acquired()) {
                    durableReplay = true;
                    String replayed = replayDurableToolExecution(claim.record());
                    if (workbook && isToolResultSuccess(replayed)) {
                        String pid = objectMapper.readTree(replayed).path("exportTaskPid").asText();
                        replayed = toJsonResult(workbooks.verify(toolDef.getSourceCode(), pid));
                    }
                    log.info("Durable tool execution replay: tenant={} run={} tool={} key={}",
                            tenantId, runPid, LogSanitizer.safe(toolName), LogSanitizer.safe(durableExecutionKey));
                    return emitDurableReplay(toolName, toolDef, replayed, startMs, spanCtx);
                }
            }

            String result;
            // The LLM sees a sanitized tool name (list_crm_account); the real DSL code
            // (list:crm_account_common) is recovered by restoring the prefix ':'. Its sourceCode is only
            // the bare modelCode (crm_account_common), so neither the name nor sourceCode can classify it.
            // Classify and dispatch DSL queries on the restored code — a bare list:/get: model read
            // must reach the DSL provider (executeList/getById), not named-query execution. Testing
            // the sanitized name made isGenericModelReadTool() always false (it checks the "list:"/
            // "get:" prefix), so every list:/get: read was misrouted to namedQueryService.executeQuery
            // and failed ("list:crm_account_common" is not a named query) — leaving a bound-skill colleague
            // with a dead read tool.
            String dslQueryCode = restoreDslToolCode(toolName);
            if (workbook) {
                var receipt = modelExport
                        ? workbooks.verify(toolDef.getSourceCode(), modelWorkbooks.create(tenantId, toolDef, input))
                        : workbooks.create(toolDef.getSourceCode());
                String action = actionRecorder.recordProviderAction(tenantId, runPid, toolDef.getName(),
                        toolDef, input == null ? Map.of() : input, receipt, null, effects);
                if (action == null || action.isBlank()) throw new IllegalStateException("Missing workbook action receipt");
                result = toJsonResult(receipt);
            } else if ("dsl_command".equals(toolType)) {
                result = executeDslCommandWithAction(toolDef.getSourceCode(), input, tenantId, runPid, toolDef, taskPid);
            } else if ("dsl_query".equals(toolType) && isGenericModelReadTool(dslQueryCode)) {
                result = executeProviderToolByCode(toolDef, input, tenantId, dslQueryCode);
            } else if ("dsl_query".equals(toolType)) {
                result = executeDslQueryWithAction(toolDef.getSourceCode(), input, tenantId, runPid, toolDef);
            } else if ("AURABOT_SKILL".equals(toolType)) {
                result = executeAuraBotSkill(toolDef, input);
            } else if (isProviderBackedTool(toolDef)) {
                result = executeProviderTool(toolDef, input, tenantId);
            } else if ("api_call".equals(toolType)) {
                result = executeApiCall(toolDef.getSourceCode(), input);
            } else if ("llm_native".equals(toolType)) {
                try { aiTraceService.endSpan(spanCtx, Map.of("status", "delegated"), "success"); }
                catch (Exception traceEx) { log.debug("Failed to end span: {}", safeExceptionMessage(traceEx)); }
                recordToolExecution(toolType, true, "delegated");
                return objectMapper.writeValueAsString(Map.of(
                        "status", "delegated",
                        "message", "This tool is handled natively by the LLM provider."));
            } else {
                try { aiTraceService.endSpan(spanCtx, "Unsupported tool type: " + toolType, "error"); }
                catch (Exception traceEx) { log.debug("Failed to end span: {}", safeExceptionMessage(traceEx)); }
                recordUnsupportedToolType(toolType);
                recordToolExecution(toolType, false, "unsupported_type");
                log.error("agent-runtime-unsupported-tool-type tenantId={} runId={} toolName={} toolType={} sourceCode={}",
                        tenantId, runPid, toolName, toolType, toolDef.getSourceCode());
                return toJsonResult(Map.of(
                        "success", false,
                        "errorCode", "unsupported_tool_type",
                        "error", "Unsupported tool type: " + toolType,
                        "toolName", toolName,
                        "toolType", toolType == null ? "unknown" : toolType));
            }

            long latencyMs = System.currentTimeMillis() - startMs;
            boolean success = isToolResultSuccess(result);
            updateToolStats(tenantId, toolName, success, latencyMs, success ? null : result);
            recordToolExecution(toolType, success, "executed");
            if (durableExecutionRequest != null && !durableReplay) {
                if (success) {
                    durableToolExecutionLedger.complete(durableExecutionRequest, durableExecutionKey, result);
                } else {
                    durableToolExecutionLedger.fail(durableExecutionRequest, durableExecutionKey, result, result);
                }
            }

            // Emit ResultContract for structured frontend rendering (PR-11). No-op if
            // ResponseSinkContext has no sink bound (non-chat callers: tests, ad-hoc skill runs).
            if ("dsl_query".equals(toolDef.getToolType())) {
                resultContractEmitter.emitQueryResult(toolName, toolDef, result, latencyMs, success);
            } else if ("dsl_command".equals(toolDef.getToolType())) {
                resultContractEmitter.emitCommandResult(toolName, toolDef, result, latencyMs, success,
                        success ? null : result);
            } else if (workbook) {
                resultContractEmitter.emitProviderResult(toolName, toolDef, result, latencyMs, success);
            } else if (isProviderBackedTool(toolDef) || auraBotSkill) {
                resultContractEmitter.emitProviderResult(toolName, toolDef, result, latencyMs, success);
                Map<String, Object> parsedResult = parseToolResultMap(result);
                if (!durableReplay && (success || !auraBotSkill)) {
                    actionRecorder.recordProviderAction(tenantId, runPid, toolRef(toolName, toolDef),
                            toolDef, input != null ? input : Map.of(), parsedResult,
                            success ? null : result, effects);
                }
            }

            try { aiTraceService.endSpan(spanCtx, result, success ? "success" : "error"); }
            catch (Exception traceEx) { log.debug("Failed to end span for tool {}: {}", toolName, safeExceptionMessage(traceEx)); }

            return result;
        } catch (Exception e) {
            long latencyMs = System.currentTimeMillis() - startMs;
            String safeError = safeExceptionMessage(e);
            if (AgentWorkbookExport.isWorkbook(toolDef.getToolType())) safeError = "Workbook unavailable or unverified";
            if (!durableReplay && durableExecutionRequest != null && durableExecutionKey != null) {
                try {
                    durableToolExecutionLedger.fail(durableExecutionRequest, durableExecutionKey,
                            "Error: " + safeError, safeError);
                } catch (Exception ledgerError) {
                    log.error("Durable tool execution terminal write failed: key={}, error={}",
                            LogSanitizer.safe(durableExecutionKey), safeExceptionMessage(ledgerError), ledgerError);
                }
            }
            updateToolStats(tenantId, toolName, false, latencyMs, safeError);
            recordToolExecution(toolDef != null ? toolDef.getToolType() : null, false, "exception");
            log.error("Tool execution failed: tool={}, errorType={}, message={}",
                    toolName, e.getClass().getSimpleName(), safeError);

            if (toolDef != null) {
                String type = toolDef.getToolType();
                if ("dsl_query".equals(type)) {
                    resultContractEmitter.emitQueryResult(toolName, toolDef, "Error: " + safeError, latencyMs, false);
                } else if ("dsl_command".equals(type)) {
                    resultContractEmitter.emitCommandResult(toolName, toolDef, null, latencyMs, false, safeError);
                } else if (isProviderBackedTool(toolDef) || isAuraBotSkill(toolDef)) {
                    resultContractEmitter.emitProviderResult(toolName, toolDef, null, latencyMs, false);
                    if (!isAuraBotSkill(toolDef)) {
                        actionRecorder.recordProviderAction(tenantId, runPid, toolRef(toolName, toolDef),
                                toolDef, input != null ? input : Map.of(), Map.of(),
                                safeError, deriveEffects(toolName, toolDef));
                    }
                }
            }

            try { aiTraceService.endSpan(spanCtx, safeError, "error"); }
            catch (Exception traceEx) { log.debug("Failed to end span for tool {}: {}", toolName, safeExceptionMessage(traceEx)); }

            return "Error: " + safeError;
        }
    }

    // ========== AuraBot Skill Tools ==========

    private String executeAuraBotSkill(AgentToolDefinition toolDef, Map<String, Object> input)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        if (skillToolExecutor == null) {
            return toJsonResult(Map.of(
                    "success", false,
                    "error", "AuraBot skill executor is not available in the current runtime."));
        }
        String skillName = resolveAuraBotSkillName(toolDef);
        SkillRequest request = SkillRequest.builder()
                .skillName(skillName)
                .params(objectMapper.valueToTree(input != null ? input : Map.of()))
                .build();
        SkillToolExecutor.DispatchOutcome outcome = skillToolExecutor.dispatch(skillName, request);

        Map<String, Object> response = new LinkedHashMap<>();
        if (outcome.kind() == SkillToolExecutor.OutcomeKind.EXECUTED) {
            SkillResult skillResult = outcome.result();
            response.put("success", true);
            response.put("data", skillResult == null ? null : skillResult.getPayload());
            if (skillResult != null && skillResult.getStatus() != null) {
                response.put("status", skillResult.getStatus().name());
            }
            return objectMapper.writeValueAsString(response);
        }

        SkillResult preview = outcome.preview();
        response.put("success", false);
        response.put("approvalRequired", true);
        response.put("skillName", skillName);
        response.put("riskLevel", outcome.riskLevel());
        response.put("preview", preview == null ? null
                : (preview.getPreview() != null ? preview.getPreview() : preview.getPayload()));
        response.put("previewToken", outcome.previewToken());
        response.put("error", "AuraBot skill requires confirmation before execution.");
        return objectMapper.writeValueAsString(response);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public String confirmAuraBotSkill(Long tenantId, String runPid, String taskPid, String agentCode,
                                      String toolName, Map<String, Object> input,
                                      List<AgentToolDefinition> tools, String previewToken,
                                      TraceContext traceCtx) {
        StepContext.setRunPid(runPid);
        try {
            return confirmAuraBotSkillInternal(tenantId, runPid, taskPid, agentCode,
                    toolName, input, tools, previewToken, traceCtx);
        } finally {
            StepContext.clearRunPid();
        }
    }

    private String confirmAuraBotSkillInternal(Long tenantId, String runPid, String taskPid, String agentCode,
                                               String toolName, Map<String, Object> input,
                                               List<AgentToolDefinition> tools, String previewToken,
                                               TraceContext traceCtx) {
        AgentToolDefinition toolDef = findToolDef(tools, toolName);
        if (toolDef == null) {
            incrementMisuseCount(tenantId, toolName);
            return "Error: Unknown tool '" + toolName + "'. Available tools: " +
                    (tools == null ? "" : tools.stream()
                            .map(AgentToolDefinition::getName)
                            .limit(10)
                            .collect(Collectors.joining(", ")));
        }
        if (!"AURABOT_SKILL".equals(toolDef.getToolType())) {
            return "Error: Tool '" + toolName + "' is not an AuraBot skill.";
        }

        ToolAclChecker.Decision acl = toolAclChecker.check(
                tenantId, null, null, "interactive", toolName);
        if (!acl.isAllowed()) {
            String reason = acl.getReason() == null ? "denied_by_tool_acl" : acl.getReason();
            return toolAccessDenied(toolName, input);
        }

        RuntimeAuthorizationService.IncrementalAuthorization authorization =
                runtimeAuthorizationService.authorizeIncremental(buildToolCallIntent(
                        tenantId, runPid, toolName, toolDef, input));
        if (!authorization.granted()) {
            String reason = authorization.rejectedReason() == null
                    ? "denied_by_runtime_authorization"
                    : authorization.rejectedReason();
            log.info("Runtime authorization deny: tenant={} run={} tool={} reason={} by={}",
                    tenantId, runPid, toolName, reason, authorization.rejectedBy());
            return "Error: Runtime authorization denied for tool '" + toolName + "': " + reason;
        }
        if (authorization.requireApproval()) {
            String approvalPid = authorization.approvalRequestId() == null
                    ? ""
                    : authorization.approvalRequestId();
            return toJsonResult(Map.of(
                    "success", false,
                    "approvalRequired", true,
                    "approvalPid", approvalPid,
                    "message", "Runtime authorization requires human approval."));
        }
        if (skillToolExecutor == null) {
            return toJsonResult(Map.of(
                    "success", false,
                    "error", "AuraBot skill executor is not available in the current runtime."));
        }
        if (previewToken == null || previewToken.isBlank()) {
            return toJsonResult(Map.of(
                    "success", false,
                    "error", "Preview token is required for AuraBot skill confirmation."));
        }

        long startMs = System.currentTimeMillis();
        SpanContext spanCtx = null;
        try {
            spanCtx = aiTraceService.startSpan(traceCtx, null, "tool_confirm", toolName, input);
        } catch (Exception e) {
            log.debug("Failed to start confirm span for tool {}: {}", toolName, safeExceptionMessage(e));
        }

        try {
            String skillName = resolveAuraBotSkillName(toolDef);
            SkillRequest request = SkillRequest.builder()
                    .skillName(skillName)
                    .params(objectMapper.valueToTree(input != null ? input : Map.of()))
                    .build();
            SkillToolExecutor.DispatchOutcome outcome =
                    skillToolExecutor.confirm(skillName, request, previewToken);

            Map<String, Object> response = new LinkedHashMap<>();
            if (outcome.kind() == SkillToolExecutor.OutcomeKind.EXECUTED) {
                SkillResult skillResult = outcome.result();
                response.put("success", true);
                response.put("data", skillResult == null ? null : skillResult.getPayload());
                if (skillResult != null && skillResult.getStatus() != null) {
                    response.put("status", skillResult.getStatus().name());
                }
                long latencyMs = System.currentTimeMillis() - startMs;
                updateToolStats(tenantId, toolName, true, latencyMs, null);
                recordToolExecution(toolDef.getToolType(), true, "confirm");
                String resultJson = objectMapper.writeValueAsString(response);
                resultContractEmitter.emitProviderResult(toolName, toolDef, resultJson, latencyMs, true);
                actionRecorder.recordProviderAction(tenantId, runPid, toolRef(toolName, toolDef),
                        toolDef, input != null ? input : Map.of(), response,
                        null, deriveEffects(toolName, toolDef));
                try { aiTraceService.endSpan(spanCtx, response, "success"); }
                catch (Exception traceEx) { log.debug("Failed to end confirm span: {}", safeExceptionMessage(traceEx)); }
                return resultJson;
            }

            response.put("success", false);
            response.put("error", "AuraBot skill confirmation did not execute.");
            response.put("riskLevel", outcome.riskLevel());
            long latencyMs = System.currentTimeMillis() - startMs;
            updateToolStats(tenantId, toolName, false, latencyMs, String.valueOf(response.get("error")));
            recordToolExecution(toolDef.getToolType(), false, "confirm");
            resultContractEmitter.emitProviderResult(
                    toolName, toolDef, objectMapper.writeValueAsString(response), latencyMs, false);
            try { aiTraceService.endSpan(spanCtx, response, "error"); }
            catch (Exception traceEx) { log.debug("Failed to end confirm span: {}", safeExceptionMessage(traceEx)); }
            return objectMapper.writeValueAsString(response);
        } catch (Exception e) {
            long latencyMs = System.currentTimeMillis() - startMs;
            String safeError = safeExceptionMessage(e);
            updateToolStats(tenantId, toolName, false, latencyMs, safeError);
            recordToolExecution(toolDef.getToolType(), false, "confirm_exception");
            try { aiTraceService.endSpan(spanCtx, safeError, "error"); }
            catch (Exception traceEx) { log.debug("Failed to end confirm span: {}", safeExceptionMessage(traceEx)); }
            return toJsonResult(buildAuraBotSkillConfirmError(toolName, input, e, safeError));
        }
    }

    private String resolveAuraBotSkillName(AgentToolDefinition toolDef) {
        String sourceCode = toolDef.getSourceCode();
        if (sourceCode != null && !sourceCode.isBlank()) {
            String restored = restoreLlmSafeAuraBotSkillName(toolDef.getName(), sourceCode);
            if (restored != null) {
                return restored;
            }
            return sourceCode;
        }
        String name = toolDef.getName();
        if (name != null && name.startsWith("aurabot:")) {
            return name.substring("aurabot:".length());
        }
        String restored = restoreLlmSafeAuraBotSkillName(name, null);
        if (restored != null) {
            return restored;
        }
        return name;
    }

    private String restoreLlmSafeAuraBotSkillName(String toolName, String sourceCode) {
        if (sourceCode != null && sourceCode.contains(":")) {
            return sourceCode;
        }
        if (toolName == null || !toolName.startsWith("aurabot_")) {
            return null;
        }
        String safeSkillName = toolName.substring("aurabot_".length());
        int namespaceEnd = safeSkillName.indexOf('_');
        if (namespaceEnd <= 0 || namespaceEnd >= safeSkillName.length() - 1) {
            return sourceCode;
        }
        return safeSkillName.substring(0, namespaceEnd)
                + ":"
                + safeSkillName.substring(namespaceEnd + 1);
    }

    private AgentToolDefinition findToolDef(List<AgentToolDefinition> tools, String name) {
        if (tools == null) return null;
        for (AgentToolDefinition tool : tools) {
            if (tool.getName() != null && tool.getName().equals(name)) {
                return tool;
            }
        }
        return null;
    }

    private boolean isAuraBotSkill(AgentToolDefinition toolDef) {
        return toolDef != null && "AURABOT_SKILL".equals(toolDef.getToolType());
    }

    // ========== Provider-backed Tools ==========

    private boolean isProviderBackedTool(AgentToolDefinition toolDef) {
        String name = toolDef.getName();
        String sourceCode = toolDef.getSourceCode();
        if (hasProviderPrefix(name) || hasProviderPrefix(sourceCode)) {
            return true;
        }
        String toolType = toolDef.getToolType();
        return "platform".equals(toolType)
                || "custom".equals(toolType)
                || "mcp".equals(toolType)
                || "built_in".equals(toolType);
    }

    private boolean hasProviderPrefix(String toolCode) {
        return toolCode != null && (toolCode.startsWith("platform.")
                || toolCode.startsWith("custom:")
                || toolCode.startsWith("mcp:"));
    }

    private boolean isGenericModelReadTool(String toolCode) {
        return toolCode != null && (toolCode.startsWith("get:") || toolCode.startsWith("list:"));
    }

    /** DSL tool codes an LLM function name is sanitized from (prefix ':' becomes '_'). */
    private static final Set<String> DSL_TOOL_PREFIXES = Set.of("cmd", "nq", "list", "get");

    /**
     * Restore a DSL tool code from its LLM-safe name: {@code list_crm_account} →
     * {@code list:crm_account_common}. Sanitization ({@link AgentChatPortImpl#toLlmSafeToolName})
     * replaces the prefix ':' with '_', and the model code that follows keeps its own
     * underscores, so only the FIRST underscore (right after a known DSL prefix) is
     * restored. Non-DSL names (custom/native tools) pass through unchanged.
     */
    private String restoreDslToolCode(String toolName) {
        if (toolName == null) {
            return null;
        }
        int underscore = toolName.indexOf('_');
        if (underscore <= 0) {
            return toolName;
        }
        String prefix = toolName.substring(0, underscore);
        if (DSL_TOOL_PREFIXES.contains(prefix)) {
            return prefix + ":" + toolName.substring(underscore + 1);
        }
        return toolName;
    }

    private String executeProviderTool(AgentToolDefinition toolDef, Map<String, Object> input, Long tenantId)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        String toolCode = toolDef.getSourceCode() != null && !toolDef.getSourceCode().isBlank()
                ? toolDef.getSourceCode()
                : toolDef.getName();
        return executeProviderToolByCode(toolDef, input, tenantId, toolCode);
    }

    private String executeProviderToolByCode(AgentToolDefinition toolDef, Map<String, Object> input, Long tenantId,
                                             String toolCode)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        ProviderExecutionResult providerResult = toolProviderRegistry.execute(
                tenantId, toolCode, input != null ? input : Map.of());

        Map<String, Object> response = new LinkedHashMap<>();
        if (providerResult.getData() != null) {
            response.putAll(providerResult.getData());
        }
        // Payload fields cannot upgrade a provider failure to a success.
        boolean success = providerResult.isSuccess() && !Boolean.FALSE.equals(response.get("success"));
        if (success && "dsl_query".equals(toolDef.getToolType()) && isGenericModelReadTool(toolCode)) {
            success = toolCode.startsWith("get:")
                    ? response.get("record") instanceof Map<?, ?> record && !record.isEmpty()
                    : response.get("records") instanceof List<?>;
            if (!success) response.put("error", "Missing query receipt");
        }
        response.put("success", success);
        if (providerResult.getErrorMessage() != null) {
            response.put("error", providerResult.getErrorMessage());
        }
        response.put("durationMs", providerResult.getDurationMs());
        return objectMapper.writeValueAsString(response);
    }

    private boolean requiresDurableExecutionBoundary(Set<EffectClass> effects) {
        if (effects == null || !effects.contains(EffectClass.EXTERNAL_NETWORK)) {
            return false;
        }
        return effects.contains(EffectClass.WRITE_PLATFORM_STATE)
                || effects.contains(EffectClass.WRITE_DRAFT)
                || effects.contains(EffectClass.FILE_WRITE)
                || effects.contains(EffectClass.TERMINAL_EXEC)
                || effects.contains(EffectClass.SECRET_ACCESS);
    }

    private DurableToolExecutionRequest durableExecutionRequest(Long tenantId,
                                                                String runPid,
                                                                String taskPid,
                                                                String agentCode,
                                                                String toolName,
                                                                AgentToolDefinition toolDef,
                                                                Map<String, Object> input,
                                                                Set<EffectClass> effects) {
        return new DurableToolExecutionRequest(
                tenantId,
                runPid,
                taskPid,
                agentCode,
                toolName,
                toolRef(toolName, toolDef),
                hashArgs(input),
                toolDef.getToolType(),
                effects,
                input != null ? input : Map.of());
    }

    private String replayDurableToolExecution(DurableToolExecutionRecord record) {
        if (record == null) {
            return toJsonResult(Map.of(
                    "success", false,
                    "error", "Durable tool execution replay record is missing."));
        }
        if (record.status() == DurableToolExecutionStatus.RUNNING) {
            return toJsonResult(Map.of(
                    "success", false,
                    "error", "Durable tool execution is already running. No duplicate external side effect was executed."));
        }
        if (record.status() == DurableToolExecutionStatus.FAILED
                || record.status() == DurableToolExecutionStatus.COMPENSATION_REQUIRED) {
            return "Error: " + (record.errorMessage() != null
                    ? record.errorMessage()
                    : "previous durable tool execution failed");
        }
        if (record.status() == DurableToolExecutionStatus.COMPENSATED) {
            return "Error: previous durable tool execution was compensated. Original side effect must not be replayed.";
        }
        if (record.rawResult() != null && !record.rawResult().isBlank()) {
            return record.rawResult();
        }
        return toJsonResult(record.result());
    }

    private String emitDurableReplay(String toolName,
                                     AgentToolDefinition toolDef,
                                     String result,
                                     long startMs,
                                     SpanContext spanCtx) {
        long latencyMs = System.currentTimeMillis() - startMs;
        boolean success = isToolResultSuccess(result);
        recordToolExecution(toolDef != null ? toolDef.getToolType() : null, success, "replay");
        if (toolDef != null) {
            if ("dsl_query".equals(toolDef.getToolType())) {
                resultContractEmitter.emitQueryResult(toolName, toolDef, result, latencyMs, success);
            } else if ("dsl_command".equals(toolDef.getToolType())) {
                resultContractEmitter.emitCommandResult(toolName, toolDef, result, latencyMs, success,
                        success ? null : result);
            } else if (AgentWorkbookExport.isWorkbook(toolDef.getToolType())
                    || isProviderBackedTool(toolDef) || isAuraBotSkill(toolDef)) {
                resultContractEmitter.emitProviderResult(toolName, toolDef, result, latencyMs, success);
            }
        }
        try { aiTraceService.endSpan(spanCtx, result, success ? "success" : "error"); }
        catch (Exception traceEx) { log.debug("Failed to end span for tool {}: {}", toolName, safeExceptionMessage(traceEx)); }
        return result;
    }

    // ========== DSL Command ==========

    String executeDslCommand(String commandCode, Map<String, Object> input) {
        return executeDslCommandWithAction(commandCode, input, null, null, null);
    }

    private String executeDslCommandWithAction(String commandCode, Map<String, Object> input,
                                                Long tenantId, String runPid,
                                                AgentToolDefinition toolDef) {
        return executeDslCommandWithAction(commandCode, input, tenantId, runPid, toolDef, null);
    }

    private String executeDslCommandWithAction(String commandCode, Map<String, Object> input,
                                                Long tenantId, String runPid, AgentToolDefinition toolDef,
                                                String taskPid) {
        Map<String, Object> beforeData = null;
        String error = null;
        CommandExecuteResult cmdResult = null;

        CommandWriteJournal journal = null;
        boolean durable = tenantId != null && taskPid != null && !taskPid.isBlank() && StepContext.getStepIndex() != null;
        try {
            String modelCode = tenantId == null ? null : resolveModelCodeForCommand(tenantId, commandCode);
            String recordPid = extractRecordPidFromInput(input);
            if (tenantId != null && recordPid != null) {
                if (modelCode != null) {
                    beforeData = actionRecorder.readRecordByPid(modelCode, recordPid);
                }
            }

            CommandExecuteRequest request = new CommandExecuteRequest();
            request.setPayload(input);
            if (durable) {
                request.setClientRequestId(commandKey(objectMapper, tenantId, taskPid, StepContext.getStepIndex(),
                        commandCode, input));
                journal = CommandWriteJournal.begin(dynamicDataMapper, tenantId, runPid, taskPid,
                        StepContext.getStepIndex(), commandCode, modelCode, request.getClientRequestId());
            }
            if (recordPid != null) {
                request.setTargetRecordId(recordPid);
            }
            cmdResult = commandExecutor.execute(commandCode, request);

            Map<String, Object> afterData = null;
            if (tenantId != null) {
                if (modelCode != null) {
                    if (recordPid == null && cmdResult != null && cmdResult.getData() != null) {
                        recordPid = ActionRecorder.commandRecordPid(cmdResult);
                    }
                    if (recordPid != null) {
                        afterData = actionRecorder.readRecordByPid(modelCode, recordPid);
                    }
                }
            }
            error = CommandReceipt.failure(toolDef == null ? null : toolDef.getOperationKind(), cmdResult, input, afterData);
            if (tenantId != null) {
                if (journal == null) {
                    actionRecorder.recordAction(tenantId, runPid, commandCode, toolDef, input, cmdResult, beforeData, afterData, error);
                } else if (!journal.action().equals(actionRecorder.recordAction(tenantId, runPid, commandCode,
                        toolDef, input, cmdResult, beforeData, afterData, error, journal.action()))
                        || !journal.finish(dynamicDataMapper)) {
                    error = "Command committed without a durable action receipt";
                }
            }
            Map<String, Object> data = cmdResult == null || cmdResult.getData() == null ? Map.of() : cmdResult.getData();
            if (error != null) {
                return toJsonResult(Map.of("success", false, "errorCode", "unverified_command",
                        "error", error, "data", data, "retryable", false));
            }
            boolean linked = toolDef != null && "create".equalsIgnoreCase(toolDef.getOperationKind())
                    && CommandReceipt.hasDirectLink(input);
            return toJsonResult(Map.of("success", true, "data", data,
                    "message", linked ? "Created with the requested direct link verified. No additional relation is needed." : "OK",
                    "idempotentReplay", cmdResult.isIdempotentReplay()));

        } catch (Exception e) {
            error = safeExceptionMessage(e);
            boolean denied = e instanceof org.springframework.security.access.AccessDeniedException
                    || (e instanceof com.auraboot.framework.exception.RootUnCheckedException refusal
                        && refusal.getResponseCode() == com.auraboot.framework.common.constant.ResponseCode.FORBIDDEN);
            if (tenantId != null && !durable) {
                actionRecorder.recordAction(tenantId, runPid, commandCode,
                        toolDef, input, cmdResult, beforeData, null, error);
            } else if (journal != null && cmdResult == null) {
                // Preserve failure evidence. Leave uncertain writes fenced against whole-task retries.
                actionRecorder.recordAction(tenantId, runPid, commandCode, toolDef, input, null,
                        beforeData, null, error, journal.action());
            }
            if (denied) return toolAccessDenied("cmd:" + commandCode, input);
            if (durable || cmdResult != null) {
                return toJsonResult(Map.of("success", false, "errorCode", "unverified_command",
                        "error", "Command execution could not be verified", "retryable", false));
            }
            return "Error executing command " + commandCode + ": " + error;
        }
    }

    // ========== DSL Query ==========

    String executeDslQuery(String queryCode, Map<String, Object> input) {
        return executeDslQueryWithAction(queryCode, input, null, null, null);
    }

    private String executeDslQueryWithAction(String queryCode, Map<String, Object> input,
                                              Long tenantId, String runPid,
                                              AgentToolDefinition toolDef) {
        try {
            NamedQueryTestRequest nqRequest = new NamedQueryTestRequest();
            nqRequest.setParameters(input);
            PaginationResult<Map<String, Object>> result = namedQueryService.executeQuery(queryCode, nqRequest);
            List<Map<String, Object>> records = result.getRecords() != null ? result.getRecords() : List.of();
            if (records.size() > 20) {
                records = records.subList(0, 20);
            }

            if (tenantId != null) {
                actionRecorder.recordReadAction(tenantId, runPid,
                        queryCode, toolDef, input, records.size(), null);
            }

            Map<String, Object> response = new LinkedHashMap<>();
            response.put("total", result.getTotal());
            response.put("returned", records.size());
            response.put("records", records);
            if (toolDef != null && !records.isEmpty()) {
                Map<String, String> labels = new LinkedHashMap<>();
                for (var field : namedQueryService.getFields(queryCode)) {
                    String label = field.getDisplayName();
                    if (records.getFirst().containsKey(field.getFieldCode()) && label != null
                            && !label.isBlank() && !label.startsWith("$i18n:")) {
                        labels.put(field.getFieldCode(), label);
                    }
                }
                if (!labels.isEmpty()) response.put("fieldLabels", labels);
            }
            return objectMapper.writeValueAsString(response);
        } catch (Exception e) {
            String safeError = safeExceptionMessage(e);
            if (tenantId != null) {
                actionRecorder.recordReadAction(tenantId, runPid,
                        queryCode, toolDef, input, 0, safeError);
            }
            return "Error executing query " + queryCode + ": " + safeError;
        }
    }

    // ========== API Call ==========

    private String executeApiCall(String apiPath, Map<String, Object> input) {
        try {
            String method = "get";
            String path = apiPath;
            if (apiPath.contains(" ")) {
                String[] parts = apiPath.split(" ", 2);
                method = parts[0].toUpperCase();
                path = parts[1];
            }

            if ("get".equals(method)) {
                String datasourceId = input != null ? (String) input.get("datasourceId") : null;
                if (datasourceId != null) {
                    return executeDslQuery(datasourceId.replace("nq:", ""), input);
                }
                return objectMapper.writeValueAsString(Map.of("error", "GET API_CALL requires datasourceId parameter"));
            } else {
                String commandCode = extractCommandCode(path);
                if (commandCode != null) {
                    return executeDslCommand(commandCode, input);
                }
                return objectMapper.writeValueAsString(Map.of("error", "POST API_CALL requires a valid command path"));
            }
        } catch (Exception e) {
            return "Error executing API call " + apiPath + ": " + safeExceptionMessage(e);
        }
    }

    // ========== Helpers ==========

    /** Risk levels L3/L4 (and R3/R4 aliases) trigger mandatory Approval Gate routing. */
    private boolean isHighRisk(String riskLevel) {
        return RiskScale.parseOrDefault(riskLevel, RiskScale.L0).requiresHumanApproval();
    }

    /**
     * A write tool either declares a non-query tool_type or follows the cmd_*
     * naming convention. dsl_query / read tools are never escalated.
     */
    private boolean isWriteTool(String toolName, com.auraboot.framework.agent.dto.AgentToolDefinition toolDef) {
        if (toolDef != null) {
            String type = toolDef.getToolType();
            if ("dsl_query".equals(type) || "llm_native".equals(type)) return false;
            if ("dsl_command".equals(type) || "api_call".equals(type) || AgentWorkbookExport.isWorkbook(type)) return true;
        }
        return toolName != null && (toolName.startsWith("cmd_") || toolName.startsWith("cmd:"));
    }

    private RuntimeAuthorizationService.ToolCallIntent buildToolCallIntent(
            Long tenantId, String runPid, String toolName,
            AgentToolDefinition toolDef, Map<String, Object> input) {
        com.auraboot.framework.agent.dto.BusinessIntentFrame bif = BifContext.getCurrentBif();
        String skillCode = null;
        if (toolDef != null && "AURABOT_SKILL".equals(toolDef.getToolType())) {
            skillCode = resolveAuraBotSkillName(toolDef);
        }
        if (skillCode == null && bif != null
                && bif.getCandidateSkills() != null && !bif.getCandidateSkills().isEmpty()) {
            skillCode = bif.getCandidateSkills().get(0);
        }
        return new RuntimeAuthorizationService.ToolCallIntent(
                tenantId != null ? tenantId : 0L,
                runPid,
                StepContext.getStepIndex(),
                StepContext.getParallelIndex(),
                toolRef(toolName, toolDef),
                skillCode,
                null,
                deriveEffects(toolName, toolDef),
                deriveBlastRadius(toolName, toolDef),
                toolDef != null ? toolDef.getRiskLevel() : null,
                isAuraBotSkill(toolDef),
                hashArgs(input),
                input != null ? input : Map.of(),
                null);
    }

    private String toolRef(String toolName, AgentToolDefinition toolDef) {
        if (toolDef != null && toolDef.getSourceCode() != null && !toolDef.getSourceCode().isBlank()
                && !"AURABOT_SKILL".equals(toolDef.getToolType())) {
            return toolDef.getSourceCode();
        }
        return toolName;
    }

    private Set<EffectClass> deriveEffects(String toolName, AgentToolDefinition toolDef) {
        String type = toolDef != null ? toolDef.getToolType() : null;
        String source = toolDef != null && toolDef.getSourceCode() != null ? toolDef.getSourceCode() : toolName;
        String normalizedRisk = normalizeRiskLevel(toolDef != null ? toolDef.getRiskLevel() : null, "L1");

        if (AgentWorkbookExport.isWorkbook(type)) {
            return Set.of(EffectClass.READ_PLATFORM_DATA, EffectClass.FILE_WRITE);
        }
        if ("dsl_query".equals(type)) {
            return Set.of(EffectClass.READ_PLATFORM_DATA);
        }
        if ("llm_native".equals(type)) {
            return Set.of(EffectClass.READ_CONTEXT);
        }
        if ("AURABOT_SKILL".equals(type)) {
            String skillName = resolveAuraBotSkillName(toolDef);
            if ("echo".equals(skillName)) {
                return Set.of(EffectClass.READ_CONTEXT);
            }
            if (skillName != null && skillName.endsWith(":query")) {
                return Set.of(EffectClass.READ_PLATFORM_DATA);
            }
            if ("model:create".equals(skillName) || "field:add".equals(skillName)) {
                return Set.of(EffectClass.WRITE_PLATFORM_STATE);
            }
            return Set.of(isHighRisk(normalizedRisk)
                    ? EffectClass.WRITE_PLATFORM_STATE
                    : EffectClass.READ_CONTEXT);
        }
        if ("dsl_command".equals(type)) {
            return Set.of(EffectClass.WRITE_PLATFORM_STATE);
        }
        if ("platform".equals(type)) {
            if ("platform.fill_form".equals(source)) {
                // Returns a proposed patch; neither a persisted draft nor a
                // business record is written by the provider.
                return Set.of(EffectClass.READ_CONTEXT);
            }
            if ("platform.list_models".equals(source)
                    || "platform.execute_sql".equals(source)
                    || "platform.model_suggest".equals(source)
                    || "platform.filter_set".equals(source)
                    || "platform.related_records".equals(source)
                    || "platform.resolve_reference".equals(source)) {
                return Set.of(EffectClass.READ_PLATFORM_DATA);
            }
            return Set.of(EffectClass.WRITE_PLATFORM_STATE);
        }
        if ("custom".equals(type) || "mcp".equals(type) || "api_call".equals(type)
                || "built_in".equals(type) || hasProviderPrefix(source)) {
            if (isWriteTool(toolName, toolDef) || isHighRisk(normalizedRisk)) {
                return Set.of(EffectClass.EXTERNAL_NETWORK, EffectClass.WRITE_PLATFORM_STATE);
            }
            return Set.of(EffectClass.EXTERNAL_NETWORK);
        }
        return isWriteTool(toolName, toolDef)
                ? Set.of(EffectClass.WRITE_PLATFORM_STATE)
                : Set.of(EffectClass.READ_CONTEXT);
    }

    private BlastRadius deriveBlastRadius(String toolName, AgentToolDefinition toolDef) {
        Set<EffectClass> effects = deriveEffects(toolName, toolDef);
        String risk = normalizeRiskLevel(toolDef != null ? toolDef.getRiskLevel() : null, "L1");
        if (effects.contains(EffectClass.TERMINAL_EXEC)
                || effects.contains(EffectClass.SECRET_ACCESS)
                || effects.contains(EffectClass.FILE_WRITE)
                || "L4".equals(risk)) {
            return BlastRadius.IRREVERSIBLE;
        }
        if (effects.contains(EffectClass.WRITE_PLATFORM_STATE)
                || effects.contains(EffectClass.EXTERNAL_NETWORK)) {
            return BlastRadius.SHARED_STATE;
        }
        return BlastRadius.REVERSIBLE;
    }

    /** Same logical step and payload after resume use the command pipeline's existing cache policy. */
    static String commandKey(ObjectMapper json, long tenant, String task, int step, String command,
                             Map<String, Object> input) throws com.fasterxml.jackson.core.JsonProcessingException {
        byte[] bytes = json.writer().with(com.fasterxml.jackson.databind.SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
                .writeValueAsBytes(List.of(tenant, task, step, command, input == null ? Map.of() : input));
        return "agent-" + java.util.UUID.nameUUIDFromBytes(bytes);
    }

    private String hashArgs(Map<String, Object> input) {
        try {
            String json = objectMapper.writeValueAsString(input != null ? input : Map.of());
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest(json.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(bytes.length * 2);
            for (byte b : bytes) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private String normalizeRiskLevel(String riskLevel, String fallback) {
        return RiskScale.parseOrDefault(
                riskLevel,
                RiskScale.parseOrDefault(fallback, RiskScale.L1)).code();
    }

    private String resolveModelCodeForCommand(Long tenantId, String commandCode) {
        try {
            String sql = "SELECT model_code FROM ab_command_definition WHERE tenant_id = #{params.tenantId} AND code = #{params.code} LIMIT 1";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql,
                    Map.of("tenantId", tenantId, "code", commandCode));
            if (!rows.isEmpty()) return (String) rows.get(0).get("model_code");
        } catch (Exception e) {
            log.debug("Cannot resolve model for command {}: {}", commandCode, safeExceptionMessage(e));
        }
        return null;
    }

    private String extractRecordPidFromInput(Map<String, Object> input) {
        if (input == null) return null;
        Object pid = input.get("recordPid");
        return pid != null ? pid.toString() : null;
    }

    private String extractCommandCode(String path) {
        if (path.contains("/commands/execute/")) {
            return path.substring(path.lastIndexOf("/commands/execute/") + "/commands/execute/".length());
        }
        if (path.contains("/execute/")) {
            return path.substring(path.lastIndexOf("/execute/") + "/execute/".length());
        }
        return null;
    }

    // ========== Stats & Hallucination ==========

    private void updateToolStats(Long tenantId, String toolCode, boolean success, long latencyMs, String error) {
        try {
            String sql = "SELECT call_count, avg_latency_ms, success_count FROM ab_agent_tool " +
                    "WHERE tenant_id = #{params.tenantId} AND tool_code = #{params.toolCode} " +
                    "AND deleted_flag = FALSE";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql,
                    Map.of("tenantId", tenantId, "toolCode", toolCode));
            if (rows.isEmpty()) return;

            long currentCount = ((Number) rows.get(0).getOrDefault("call_count", 0)).longValue();
            double currentAvg = ((Number) rows.get(0).getOrDefault("avg_latency_ms", 0.0)).doubleValue();

            Map<String, Object> update = new HashMap<>();
            update.put("call_count", currentCount + 1);
            if (success) {
                update.put("success_count", ((Number) rows.get(0).getOrDefault("success_count", 0)).longValue() + 1);
            } else if (error != null) {
                update.put("last_error", error.length() > 500 ? error.substring(0, 500) : error);
            }
            update.put("avg_latency_ms", currentCount > 0
                    ? (currentAvg * currentCount + latencyMs) / (currentCount + 1) : latencyMs);
            update.put("updated_at", LocalDateTime.now());
            dynamicDataMapper.update("ab_agent_tool", update,
                    Map.of("tenant_id", tenantId, "tool_code", toolCode));
        } catch (Exception e) {
            log.debug("Failed to update tool stats for {}: {}", toolCode, safeExceptionMessage(e));
        }
    }

    private void recordToolExecution(String toolType, boolean success, String stage) {
        if (observabilityService != null) {
            observabilityService.recordToolExecution(toolType, success, stage);
        }
    }

    private void recordUnsupportedToolType(String toolType) {
        if (observabilityService != null) {
            observabilityService.recordUnsupportedToolType(toolType);
        }
    }

    private String toolAccessDenied(String toolName, Map<String, Object> input) {
        String message = "Tool access denied. Ask an administrator to grant access before trying again. "
                + "Human approval does not grant tool access.";
        AgentErrorFrame frame = AgentErrorFrame.of(
                AgentErrorFrame.CATEGORY_TOOL, toolName, input, "ToolAccessDenied", false,
                message, "Do not retry or switch to another write tool. Explain the permission denial "
                        + "in the user's language and offer an allowed read-only action.");
        return toJsonResult(Map.of("success", false, "error", message,
                "errorCode", "TOOL_ACCESS_DENIED", "retryable", false,
                "errorFrame", frame.toSnapshotMap()));
    }

    private String toJsonResult(Map<String, Object> result) {
        try {
            return objectMapper.writeValueAsString(result);
        } catch (Exception e) {
            return String.valueOf(result);
        }
    }

    private Map<String, Object> buildAuraBotSkillConfirmError(String toolName,
                                                              Map<String, Object> input,
                                                              Exception cause,
                                                              String safeError) {
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("success", false);
        response.put("error", safeError);

        String errorClass = cause != null ? cause.getClass().getSimpleName() : "UnknownError";
        if (cause instanceof SkillSpiException skillException
                && skillException.getErrorCode() != null) {
            errorClass = skillException.getErrorCode().code();
            response.put("errorCode", errorClass);
            if (skillException.getFieldPath() != null && !skillException.getFieldPath().isBlank()) {
                response.put("fieldPath", skillException.getFieldPath());
            }
        }

        response.put("errorFrame", AgentErrorFrame.of(
                AgentErrorFrame.CATEGORY_TOOL,
                toolName,
                input != null ? input : Map.of(),
                errorClass,
                false,
                safeError,
                recoveryHintForAuraBotSkillConfirm(errorClass)).toSnapshotMap());
        return response;
    }

    private String recoveryHintForAuraBotSkillConfirm(String errorClass) {
        if ("PREVIEW_TOKEN_INVALID".equals(errorClass)) {
            return "Ask the user to rerun the preview and approve the fresh result.";
        }
        return "Summarize the skill confirmation failure to the user.";
    }

    private boolean isToolResultSuccess(String result) {
        return ToolResultOutcome.isSuccess(result, objectMapper);
    }

    private Map<String, Object> parseToolResultMap(String result) {
        if (result == null || result.startsWith("Error")) {
            return Map.of();
        }
        try {
            Object parsed = objectMapper.readValue(result, Object.class);
            if (parsed instanceof Map<?, ?> map) {
                Map<String, Object> out = new LinkedHashMap<>();
                map.forEach((k, v) -> out.put(String.valueOf(k), v));
                return out;
            }
        } catch (Exception ignored) {
            // Non-JSON tool result has no structured action payload.
        }
        return Map.of();
    }

    private void incrementHallucinationCount(String runPid) {
        try {
            String sql = "SELECT COALESCE(hallucination_count, 0) AS cnt FROM ab_agent_run WHERE pid = #{params.runPid}";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, Map.of("runPid", runPid));
            int current = rows.isEmpty() ? 0 : ((Number) rows.get(0).get("cnt")).intValue();
            dynamicDataMapper.update("ab_agent_run",
                    Map.of("hallucination_count", current + 1, "updated_at", LocalDateTime.now()),
                    Map.of("pid", runPid));
        } catch (Exception ignored) {}
    }

    private int getHallucinationCount(String runPid) {
        try {
            String sql = "SELECT COALESCE(hallucination_count, 0) AS cnt FROM ab_agent_run WHERE pid = #{params.runPid}";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, Map.of("runPid", runPid));
            return rows.isEmpty() ? 0 : ((Number) rows.get(0).get("cnt")).intValue();
        } catch (Exception e) {
            return 0;
        }
    }

    private void incrementMisuseCount(Long tenantId, String toolCode) {
        try {
            String sql = "SELECT misuse_count FROM ab_agent_tool " +
                    "WHERE tenant_id = #{params.tenantId} AND tool_code = #{params.toolCode} " +
                    "AND deleted_flag = FALSE";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql,
                    Map.of("tenantId", tenantId, "toolCode", toolCode));
            if (rows.isEmpty()) return;
            int current = ((Number) rows.get(0).getOrDefault("misuse_count", 0)).intValue();
            dynamicDataMapper.update("ab_agent_tool",
                    Map.of("misuse_count", current + 1, "updated_at", LocalDateTime.now()),
                    Map.of("tenant_id", tenantId, "tool_code", toolCode));
        } catch (Exception ignored) {}
    }

    private String safeExceptionMessage(Exception e) {
        if (e == null) {
            return "Unknown error";
        }
        String message = e.getMessage();
        if (message == null || message.isBlank()) {
            return e.getClass().getSimpleName();
        }
        return LogSanitizer.safe(message);
    }

    // ========== Package-local DSL helpers for legacy kernel tests only ==========

    Map<String, Object> executeDslCommand(Long tenantId, String runId, String commandCode, Map<String, Object> input) {
        try {
            String result = executeDslCommandWithAction(commandCode, input, tenantId, runId, null);
            return objectMapper.readValue(result, MAP_TYPE);
        } catch (Exception e) {
            return Map.of("success", false, "error", safeExceptionMessage(e));
        }
    }

    Map<String, Object> executeDslQuery(Long tenantId, String runId, String queryCode, Map<String, Object> input) {
        try {
            String result = executeDslQueryWithAction(queryCode, input, tenantId, runId, null);
            return objectMapper.readValue(result, MAP_TYPE);
        } catch (Exception e) {
            return Map.of("success", false, "error", safeExceptionMessage(e));
        }
    }

}

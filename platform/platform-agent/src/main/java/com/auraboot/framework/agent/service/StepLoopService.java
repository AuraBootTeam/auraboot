package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.dto.AgentPlanStep;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.metrics.ParallelToolMetrics;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.runtime.LlmResponseGuard;
import com.auraboot.framework.agent.runtime.LlmRuntimeResolver;
import com.auraboot.framework.agent.runtime.DurableWorkflowCheckpointStore;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.stream.Collectors;

/**
 * ACP Kernel: Step Loop service.
 *
 * Extracted from AgentRunService — handles the LLM chat loop and plan step execution.
 * Pure method extraction, no logic changes.
 */
@Slf4j
@Service
public class StepLoopService {

    private final ToolLoopService toolLoopService;
    private final DynamicDataMapper dynamicDataMapper;
    private final ObjectMapper objectMapper;
    private final LlmProviderFactory providerFactory;
    private final AiTraceService aiTraceService;
    private final AgentApprovalGateService approvalGate;
    private final AgentProperties agentProperties;
    private final Executor asyncTaskExecutor;
    private final ParallelToolMetrics parallelToolMetrics;
    private final DurableWorkflowCheckpointStore checkpointStore;

    static final int MAX_TOOL_LOOPS = 20;

    public StepLoopService(ToolLoopService toolLoopService,
                           DynamicDataMapper dynamicDataMapper,
                           ObjectMapper objectMapper,
                           LlmProviderFactory providerFactory,
                           AiTraceService aiTraceService,
                           AgentApprovalGateService approvalGate,
                           AgentProperties agentProperties,
                           @Qualifier("asyncTaskExecutor") Executor asyncTaskExecutor,
                           ParallelToolMetrics parallelToolMetrics,
                           DurableWorkflowCheckpointStore checkpointStore) {
        this.toolLoopService = toolLoopService;
        this.dynamicDataMapper = dynamicDataMapper;
        this.objectMapper = objectMapper;
        this.providerFactory = providerFactory;
        this.aiTraceService = aiTraceService;
        this.approvalGate = approvalGate;
        this.agentProperties = agentProperties;
        this.asyncTaskExecutor = asyncTaskExecutor;
        this.parallelToolMetrics = parallelToolMetrics;
        this.checkpointStore = checkpointStore;
    }

    // =========================================================================
    // LLM Chat Loop
    // =========================================================================

    @SuppressWarnings("unchecked")
    AgentRunService.AgentLoopResult executeAgentLoop(Long tenantId, String runPid, String taskPid,
                                                      String agentCode, String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx) throws Exception {
        return executeAgentLoop(tenantId, runPid, taskPid, agentCode, systemPrompt, userMessage,
                tools, agentDef, null, provider, config, traceCtx, MAX_TOOL_LOOPS);
    }

    /**
     * Overload with configurable maxLoops — used by SkillEngine orchestration mode
     * to respect the skill's max_steps instead of the global MAX_TOOL_LOOPS.
     * Delegates to the (agentDef, skillDef) overload with {@code skillDef = null}
     * so the AgentRunService path keeps today's agent-only behavior.
     */
    @SuppressWarnings("unchecked")
    AgentRunService.AgentLoopResult executeAgentLoop(Long tenantId, String runPid, String taskPid,
                                                      String agentCode, String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx, int maxLoops) throws Exception {
        return executeAgentLoop(tenantId, runPid, taskPid, agentCode, systemPrompt, userMessage,
                tools, agentDef, null, provider, config, traceCtx, maxLoops);
    }

    /**
     * F.2 wiring: execute the agent loop with explicit skill context so the
     * per-skill {@code ab_agent_skill.execution_config} JSONB merges over the
     * per-agent {@code ab_agent_definition.execution_config} (skill wins).
     *
     * <p>Used by {@link SkillEngine#executeOrchestration} where the skill row
     * is the canonical source of {@code thinking_enabled} (e.g. seeded
     * {@code report_analysis} ships with a 8000-token thinking budget). Pass
     * {@code skillDef = null} to keep today's agent-only behavior.
     */
    @SuppressWarnings("unchecked")
    AgentRunService.AgentLoopResult executeAgentLoop(Long tenantId, String runPid, String taskPid,
                                                      String agentCode, String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      Map<String, Object> skillDef,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx, int maxLoops) throws Exception {
        return executeAgentLoop(tenantId, runPid, taskPid, agentCode, systemPrompt, userMessage, tools, agentDef,
                skillDef, provider, config, traceCtx, maxLoops, new RunToolWindow(tools));
    }

    @SuppressWarnings("unchecked")
    AgentRunService.AgentLoopResult executeAgentLoop(Long tenantId, String runPid, String taskPid,
                                                      String agentCode, String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      Map<String, Object> skillDef,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx, int maxLoops, RunToolWindow window) throws Exception {
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content(userMessage).build());

        double costLimit = agentProperties.getDefaultCostLimit();
        String guardrailsJson = (String) agentDef.get("guardrails");
        if (guardrailsJson != null && !guardrailsJson.isBlank()) {
            try {
                Map<String, Object> guardrails = objectMapper.readValue(guardrailsJson, Map.class);
                if (guardrails.containsKey("maxCostPerRun")) {
                    costLimit = ((Number) guardrails.get("maxCostPerRun")).doubleValue();
                }
            } catch (Exception ignored) {}
        }

        String model = LlmRuntimeResolver.resolveAgentModelForProvider(
                providerFactory, agentDef, config.getProviderCode());
        int maxTokens = config.getMaxTokens() > 0 ? config.getMaxTokens() : 4096;
        // P0-2 / F.2: per-skill execution_config overlays the per-agent one
        // (skill wins). When {@code skillDef} is null we degrade to agent-only,
        // preserving the original P0-2 behavior. Anthropic capability gating
        // and max_tokens auto-extension live inside AnthropicLlmProvider; here
        // we only translate the merged JSONB execution_config into a typed
        // ThinkingConfig and let the provider decide whether to honour it.
        LlmChatRequest.ThinkingConfig thinkingConfig = resolveThinkingConfig(agentDef, skillDef);

        int totalInputTokens = 0;
        int totalOutputTokens = 0;
        // Anthropic prompt-cache accounting: cache writes (1.25x base) and
        // cache reads (0.10x base) feed the cache-aware estimateCost overload
        // so the cost guard reflects real billing on cache-capable providers.
        int totalCacheCreationTokens = 0;
        int totalCacheReadTokens = 0;
        double totalCost = 0;
        String lastTextResponse = "";
        List<Map<String, Object>> toolCallLog = new ArrayList<>();


        String failure = "PARTIAL: tool loop exhausted";
        // Classic agent loop = single logical step (index 0).
        // Actions produced during this loop belong to execution_plan[0].
        StepContext.setStepIndex(0);
        try {
        for (int loop = 0; loop < maxLoops; loop++) {
            // Timeout check
            checkTimeout(runPid, LocalDateTime.now());

            var visible = window.visible(null);
            List<LlmChatRequest.Tool> llmTools = window.expose(modelTools(visible));

            LlmChatRequest request = LlmChatRequest.builder()
                    .model(model)
                    .maxTokens(maxTokens)
                    .systemPrompt(systemPrompt)
                    .messages(messages)
                    .tools(llmTools.isEmpty() ? null : llmTools)
                    .thinking(thinkingConfig)
                    .build();

            LlmChatResponse response = LlmResponseGuard.requireContent(
                    provider.chat(request, config.getApiKey(), config.getBaseUrl()),
                    "ACP agent loop");

            totalInputTokens += response.getInputTokens();
            totalOutputTokens += response.getOutputTokens();
            totalCacheCreationTokens += response.getCacheCreationInputTokens();
            totalCacheReadTokens += response.getCacheReadInputTokens();
            totalCost = provider.estimateCost(model, totalInputTokens, totalOutputTokens,
                    totalCacheCreationTokens, totalCacheReadTokens);

            if (totalCost > costLimit) {
                failure = "BUDGET_EXCEEDED";
                log.warn("Cost limit exceeded: run={}, cost={}, limit={}", runPid, totalCost, costLimit);
                break;
            }

            if (!"tool_use".equals(response.getStopReason())) {
                failure = terminalFailure(response, toolCallLog, null);
                if (failure == null && toolCallLog.isEmpty() && businessIntent()) {
                    failure = "PARTIAL: missing business receipt";
                }
                if (failure == null) lastTextResponse = finalText(response);
                break;
            }

            List<Object> assistantContent = new ArrayList<>();
            List<Object> toolResults = new ArrayList<>();

            ToolBlockBatch batch = collectToolBlocks(response, assistantContent);
            lastTextResponse = batch.lastText != null ? batch.lastText : lastTextResponse;

            checkTimeout(runPid, LocalDateTime.now());
            List<ToolResult> results = window.search(batch.toolBlocks);
            if (results == null) results = processToolUseBlocksParallel(
                    batch.toolBlocks, visible, tenantId, runPid, taskPid, agentCode, traceCtx);

            for (int i = 0; i < results.size(); i++) {
                ToolResult tr = results.get(i);
                toolResults.add(Map.of(
                        "type", "tool_result",
                        "tool_use_id", tr.toolUseId(),
                        "content", contextResult(tr.result(), tr.toolUseId())));
                if (window.isSearch(tr.name())) continue;
                toolCallLog.add(Map.of(
                        "toolUseId", tr.toolUseId(), "tool", tr.name(),
                        "input", batch.toolBlocks.get(i).getInput(),
                        "output", tr.result(),
                        "loop", loop));
            }

            if (results.stream().anyMatch(this::unverifiedCommand)) {
                failure = "PARTIAL: unverified command, review prior actions";
                break;
            }
            messages.add(LlmChatRequest.Message.builder().role("assistant").content(assistantContent).build());
            messages.add(LlmChatRequest.Message.builder().role("user").content(toolResults).build());
        }
        } finally {
            StepContext.clear();
        }

        updateRunToolCalls(runPid, toolCallLog);

        AgentRunService.AgentLoopResult result = new AgentRunService.AgentLoopResult();
        result.success = failure == null;
        result.failureReason = failure;
        if (!result.success) lastTextResponse = null;
        result.totalInputTokens = totalInputTokens;
        result.totalOutputTokens = totalOutputTokens;
        result.totalCost = totalCost;
        result.lastResponse = lastTextResponse;
        return result;
    }

    // In a detail-only review a step owns its receipt. Exposing sibling reads here lets
    // a resumed model fetch later records early and skip their required steps.
    static List<AgentToolDefinition> stepTools(List<AgentToolDefinition> visible, String planned) {
        if (planned == null || !planned.startsWith("get:") || visible.stream()
                .anyMatch(t -> t.getName() == null || !t.getName().startsWith("get:"))) return visible;
        var selected = visible.stream().filter(t -> planned.equals(t.getName())).toList();
        return selected.isEmpty() ? visible : selected;
    }

    // Once a planned detail read has its receipt, let the model summarize without
    // reusing that tool for another step's record. Keep mixed workflows unchanged.
    static boolean detailReceiptReady(List<AgentToolDefinition> visible, String planned,
                                      List<Map<String, Object>> calls, ObjectMapper mapper) {
        return planned != null && planned.startsWith("get:") && visible.size() == 1
                && planned.equals(visible.get(0).getName())
                && calls.stream().anyMatch(call -> planned.equals(call.get("tool"))
                        && call.get("output") instanceof String raw && ToolResultOutcome.isSuccess(raw, mapper));
    }

    private List<LlmChatRequest.Tool> modelTools(List<AgentToolDefinition> tools) {
        return tools.stream().map(t -> {
            var tool = LlmChatRequest.Tool.builder().name(t.getName())
                    .description(t.getDescription()).inputSchema(t.getInputSchema());
            if ("llm_native".equals(t.getToolType()) && t.getNativeToolConfig() != null) {
                tool.nativeToolConfig(parseJsonSafe(t.getNativeToolConfig()));
            }
            return tool.build();
        }).toList();
    }

    String contextResult(String raw, String callId) throws Exception {
        if (raw == null) return "Error: missing tool response";
        if (raw.length() <= 6000) return raw;
        Map<String, Object> summary = new java.util.LinkedHashMap<>();
        summary.put("toolUseId", callId);
        summary.put("truncated", true);
        summary.put("success", ToolResultOutcome.isSuccess(raw, objectMapper));
        summary.put("guidance", "Use pagination, filtering or aggregation for omitted rows.");
        try {
            var root = objectMapper.readTree(raw);
            var page = root.has("records") ? root : root.path("data");
            if (page.path("records").isArray()) {
                summary.put("total", page.path("total").asLong(page.path("records").size()));
                List<Object> preview = new ArrayList<>();
                int remaining = 4800;
                for (var row : page.path("records")) {
                    if (preview.size() >= 5 || (remaining -= row.toString().length()) < 0) break;
                    preview.add(row);
                }
                summary.put("records", preview);
                summary.put("returned", preview.size());
            } else summary.put("preview", raw.substring(0, 2000));
        } catch (com.fasterxml.jackson.core.JsonProcessingException plainText) {
            summary.put("preview", raw.substring(0, 2000));
        }
        return objectMapper.writeValueAsString(summary);
    }

    static final class UserPause extends RuntimeException {}

    // Pause only at a durable boundary. Never replay a partially executed write batch.
    private void pauseAtCheckpoint(Long tenantId, String runPid, List<AgentPlanStep> plan, int index,
                                   List<Map<String, Object>> calls) {
        var scope = Map.<String, Object>of("tenant", tenantId, "pid", runPid);
        var requests = dynamicDataMapper.selectByQuery("""
                SELECT pid FROM ab_agent_run WHERE tenant_id = #{params.tenant} AND pid = #{params.pid}
                AND run_status = 'running' AND metadata::jsonb->>'pauseRequested' = 'true'
                """, scope);
        if (requests == null || requests.isEmpty() || requests.stream().noneMatch(row ->
                row != null && runPid.equals(row.get("pid")))) return;
        persistPlan(tenantId, runPid, plan, index, "user_pause");
        updateRunToolCalls(runPid, calls);
        int changed = dynamicDataMapper.updateByQuery("""
                UPDATE ab_agent_run SET run_status = 'pending', error_message = 'WAITING_USER', updated_at = CURRENT_TIMESTAMP
                WHERE tenant_id = #{params.tenant} AND pid = #{params.pid} AND run_status = 'running'
                AND metadata::jsonb->>'pauseRequested' = 'true'
                """, scope);
        if (changed == 1) throw new UserPause();
        throw new java.util.concurrent.CancellationException("Run changed during pause");
    }

    private static boolean approvalFirst(AgentToolDefinition tool) {
        return tool != null && (tool.isRequiresApproval() || tool.isRequiresConfirmation()
                || "AURABOT_SKILL".equals(tool.getToolType()));
    }

    private boolean unverifiedCommand(ToolResult result) {
        String raw = result.result();
        if (raw == null || !raw.contains("unverified_command")) return false;
        try {
            return "unverified_command".equals(objectMapper.readTree(raw).path("errorCode").asText());
        } catch (java.io.IOException invalid) {
            return true;
        }
    }

    private static boolean businessIntent() {
        String intent = StepContext.getOpeningIntent();
        return intent != null && Set.of("query", "create", "update", "delete", "transition").contains(intent);
    }

    private static String finalText(LlmChatResponse response) {
        return response.getContent().stream().filter(b -> b != null && "text".equals(b.getType()))
                .map(LlmChatResponse.ContentBlock::getText).filter(java.util.Objects::nonNull)
                .collect(java.util.stream.Collectors.joining("\n"));
    }

    private String terminalFailure(LlmChatResponse response, List<Map<String, Object>> calls, String expected) {
        if (!"end_turn".equals(response.getStopReason()) || finalText(response).isBlank()
                || response.getContent().stream().anyMatch(b -> b != null && "tool_use".equals(b.getType()))) {
            return "PARTIAL: incomplete model response (" + response.getStopReason() + ")";
        }
        if (expected != null && !expected.isBlank() && calls.stream().noneMatch(c -> expected.equals(c.get("tool")))) {
            return "PARTIAL: missing receipt for " + expected;
        }
        long failed = calls.stream().filter(c -> !ToolResultOutcome.isSuccess((String) c.get("output"), objectMapper)).count();
        if (failed == 0) return null;
        return (failed == calls.size() ? "FAILED" : "PARTIAL") + ": failed tool calls " + failed + "/" + calls.size();
    }

    // =========================================================================
    // Plan Step Execution
    // =========================================================================

    AgentRunService.AgentLoopResult executePlanSteps(List<AgentPlanStep> plan, int startStep,
                                                      Long tenantId, String runPid, String taskPid, String agentCode,
                                                      String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx,
                                                      boolean skipApprovalForResumedStep) throws Exception {
        // Back-compat overload: callers that have not yet built a skill map
        // (or run plans without skill-tagged steps) get today's agent-only
        // thinking-config behavior — equivalent to passing an empty map.
        return executePlanSteps(plan, startStep, tenantId, runPid, taskPid, agentCode,
                systemPrompt, userMessage, tools, agentDef, null,
                provider, config, traceCtx, skipApprovalForResumedStep);
    }

    /**
     * H.3 wiring: execute plan steps with explicit per-skill thinking
     * resolution. The {@code skillByCode} map is keyed by
     * {@link AgentPlanStep#getSkillCode()} (or {@code toolCode} when skill is
     * unset — the same fallback {@code executePlanSteps} already does for
     * step.input). For each step we re-resolve {@link LlmChatRequest.ThinkingConfig}
     * by merging {@code ab_agent_skill.execution_config} on top of the
     * agent-level config (skill keys win). Replan also re-resolves so the
     * adaptive-replan LLM call inherits the skill knob of the failed step.
     *
     * <p>Pass {@code skillByCode = null} (or empty map) to preserve the
     * pre-H.3 agent-only behavior.
     */
    @SuppressWarnings("unchecked")
    public AgentRunService.AgentLoopResult executePlanSteps(List<AgentPlanStep> plan, int startStep,
                                                      Long tenantId, String runPid, String taskPid, String agentCode,
                                                      String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      Map<String, Map<String, Object>> skillByCode,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx,
                                                      boolean skipApprovalForResumedStep) throws Exception {
        return executePlanSteps(plan, startStep, tenantId, runPid, taskPid, agentCode, systemPrompt, userMessage,
                tools, agentDef, skillByCode, provider, config, traceCtx, skipApprovalForResumedStep, null);
    }

    @SuppressWarnings("unchecked")
    public AgentRunService.AgentLoopResult executePlanSteps(List<AgentPlanStep> plan, int startStep,
                                                      Long tenantId, String runPid, String taskPid, String agentCode,
                                                      String systemPrompt, String userMessage,
                                                      List<AgentToolDefinition> tools, Map<String, Object> agentDef,
                                                      Map<String, Map<String, Object>> skillByCode,
                                                      LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                                      TraceContext traceCtx,
                                                      boolean skipApprovalForResumedStep, RunToolWindow.Catalog catalog) throws Exception {
        String model = LlmRuntimeResolver.resolveAgentModelForProvider(
                providerFactory, agentDef, config.getProviderCode());
        int maxTokens = config.getMaxTokens() > 0 ? config.getMaxTokens() : 4096;
        // P0-2 baseline = agent-only thinking config. Per-step we may
        // overlay the matching ab_agent_skill.execution_config (H.3 wiring).
        LlmChatRequest.ThinkingConfig agentOnlyThinking = resolveThinkingConfig(agentDef, null);

        double costLimit = agentProperties.getDefaultCostLimit();
        String guardrailsJson = (String) agentDef.get("guardrails");
        if (guardrailsJson != null && !guardrailsJson.isBlank()) {
            try {
                Map<String, Object> guardrails = objectMapper.readValue(guardrailsJson, Map.class);
                if (guardrails.containsKey("maxCostPerRun")) {
                    costLimit = ((Number) guardrails.get("maxCostPerRun")).doubleValue();
                }
            } catch (Exception ignored) {}
        }

        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content(userMessage).build());

        double totalCost = 0;
        int totalInputTokens = 0, totalOutputTokens = 0;
        // Cache-aware token tallies for cost estimation (see executeAgentLoop).
        int totalCacheCreationTokens = 0, totalCacheReadTokens = 0;
        String lastTextResponse = "";
        List<Map<String, Object>> toolCallLog = new ArrayList<>();
        RunToolWindow window = new RunToolWindow(tools, catalog);

        // If plan is a single "Execute directly" step, use the classic agent
        // loop. Forward the matching skill row when available so the H.3 wiring
        // also covers single-step plans (e.g. report_analysis when the planner
        // collapses to one direct-execution step).
        if (startStep == 0 && plan.size() == 1 && !plan.get(0).isTerminal()
                && plan.get(0).getToolCode() == null && plan.get(0).getRequiredOperation() == null
                && !plan.get(0).isRequiresApproval()
                && plan.get(0).getStatus() != AgentPlanStep.StepStatus.AWAITING_APPROVAL
                && "Execute task directly".equals(plan.get(0).getDescription())) {
            pauseAtCheckpoint(tenantId, runPid, plan, 0, toolCallLog);
            plan.get(0).setStatus(AgentPlanStep.StepStatus.RUNNING);
            Map<String, Object> singleStepSkill = lookupSkillForStep(plan.get(0), skillByCode);
            AgentRunService.AgentLoopResult result;
            long directStarted = System.currentTimeMillis();
            try {
                result = executeAgentLoop(tenantId, runPid, taskPid, agentCode,
                        systemPrompt, userMessage, tools, agentDef, singleStepSkill,
                        provider, config, traceCtx, MAX_TOOL_LOOPS, window);
            } catch (AgentApprovalPendingException pending) {
                checkpointApproval(plan.get(0), plan, 0, tenantId, runPid, directStarted, pending);
                throw pending;
            }
            plan.get(0).setStatus(result.success ? AgentPlanStep.StepStatus.COMPLETED : AgentPlanStep.StepStatus.FAILED);
            plan.get(0).setError(result.failureReason);
            plan.get(0).setResult(result.lastResponse != null ? truncate(result.lastResponse, 200) : null);
            return result;
        }

        try {
        for (int i = startStep; i < plan.size(); i++) {
            // Bind the current step index so ActionRecorder stamps every Action
            // produced during this step with the matching execution_plan[i] index.
            StepContext.setStepIndex(i);
            AgentPlanStep step = plan.get(i);
            if (step.getStatus() == AgentPlanStep.StepStatus.FAILED) break;
            if (step.isTerminal()) {
                continue;
            }
            if (step.getStatus() != AgentPlanStep.StepStatus.AWAITING_APPROVAL) {
                pauseAtCheckpoint(tenantId, runPid, plan, i, toolCallLog);
            }
            if (skipApprovalForResumedStep && i == startStep
                    && step.getStatus() == AgentPlanStep.StepStatus.AWAITING_APPROVAL) {
                Map<String, Object> pending = step.getOutput() != null ? step.getOutput() : Map.of();
                String approvalPid = pending.get("approvalPid") instanceof String pid ? pid : null;
                if (pending.containsKey("approvalToolName") && (approvalPid == null || approvalPid.isBlank()
                        || !(pending.get("approvalInput") instanceof Map<?, ?>))) {
                    throw new org.springframework.security.access.AccessDeniedException("Saved tool approval input is incomplete");
                }
                String toolName = pending.get("approvalToolName") instanceof String name ? name
                        : step.getToolCode() != null ? step.getToolCode() : "step_" + i;
                @SuppressWarnings("unchecked")
                Map<String, Object> approvedInput = pending.get("approvalInput") instanceof Map<?, ?> input
                        ? (Map<String, Object>) input : Map.of("stepIndex", i);
                AgentToolDefinition resumedDefinition = findToolDef(tools, toolName);
                if (pending.containsKey("approvalToolName") && resumedDefinition == null) {
                    throw new org.springframework.security.access.AccessDeniedException(
                            "Saved approved tool is not available in the current tool scope");
                }
                if (pending.containsKey("approvalToolName") && ToolInputContract.validate(
                        resumedDefinition.getInputSchema(), approvedInput, objectMapper) != null) {
                    throw new org.springframework.security.access.AccessDeniedException(
                            "Approved input no longer satisfies the current tool contract");
                }
                boolean toolBoundaryClaimsApproval = pending.containsKey("approvalToolName")
                        && !"AURABOT_SKILL".equals(resumedDefinition.getToolType());
                if (!toolBoundaryClaimsApproval
                        && !approvalGate.consumeResumeGrant(tenantId, taskPid, approvalPid, toolName, approvedInput)) {
                    throw new org.springframework.security.access.AccessDeniedException(
                            "Resumed step requires an unconsumed approval for its exact input");
                }
            }
            if (skipApprovalForResumedStep && i == startStep
                    && step.getStatus() == AgentPlanStep.StepStatus.AWAITING_APPROVAL
                    && resumeApprovedToolStep(step, plan, i, tenantId, runPid, taskPid, agentCode, tools,
                    traceCtx, toolCallLog)) {
                persistPlan(tenantId, runPid, plan, i + 1, "approval_tool_resumed");
                continue;
            }
            step.setStatus(AgentPlanStep.StepStatus.RUNNING);
            step.setStartedAt(LocalDateTime.now());
            if (step.getSkillCode() == null && step.getToolCode() != null) {
                step.setSkillCode(step.getToolCode());
            }
            if (step.getInput() == null && step.getToolInput() != null) {
                step.setInput(step.getToolInput());
            }
            long stepStart = System.currentTimeMillis();

            // H.3 wiring: per-step thinking config — overlay this step's
            // skill execution_config on top of the agent baseline. Falls
            // back to the agent-only config when no skill is associated or
            // the lookup map is empty (back-compat).
            Map<String, Object> stepSkill = lookupSkillForStep(step, skillByCode);
            LlmChatRequest.ThinkingConfig thinkingConfig = stepSkill != null
                    ? resolveThinkingConfig(agentDef, stepSkill)
                    : agentOnlyThinking;

            // Check approval gate for this step
            if (step.isRequiresApproval() && !(skipApprovalForResumedStep && i == startStep)) {
                String approvalPid = approvalGate.checkAndRequestApproval(
                        tenantId, runPid, taskPid, step.getToolCode() != null ? step.getToolCode() : "step_" + i,
                        step.getDescription(), Map.of("stepIndex", i), true);
                if (approvalPid != null) {
                    step.setStatus(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
                    persistPlan(tenantId, runPid, plan, i, "approval_pending");
                    // Phase C.3d: pass approvalPid through the exception so the
                    // chokepoint can surface it as the resumption token on the
                    // confirm_required SSE event.
                    throw new AgentApprovalPendingException(approvalPid,
                            "Step " + i + " awaiting approval: " + step.getDescription());
                }
            }

            // Build step context showing progress
            String stepContext = buildStepContext(plan, i);
            String stepPrompt = stepContext + "\n\n## Current Step " + i + "\n" + step.getDescription();
            if (step.getToolCode() != null) {
                stepPrompt += "\nRequired tool for this step: " + step.getToolCode()
                        + ". Call it during this step even if another step already mentioned its result.";
            }
            stepPrompt += "\n\nExecute only this step. Once you have its evidence, return the step result. Leave later steps to the next turn.";

            messages.add(LlmChatRequest.Message.builder().role("user").content(stepPrompt).build());

            try {
                // Inner tool-calling loop for this step (max 5 calls per step)
                int firstCall = toolCallLog.size();
                boolean reachedFinalAnswer = false;
                for (int toolTurn = 0; toolTurn < 5; toolTurn++) {
                    var visible = stepTools(window.visible(step.getToolCode()), step.getToolCode());
                    boolean summarize = plan.size() > 1 && detailReceiptReady(visible, step.getToolCode(),
                            toolCallLog.subList(firstCall, toolCallLog.size()), objectMapper);
                    if (summarize) visible = List.of();
                    List<LlmChatRequest.Tool> llmTools = summarize ? List.of() : window.expose(modelTools(visible));

                    LlmChatRequest request = LlmChatRequest.builder()
                            .model(model)
                            .maxTokens(maxTokens)
                            .systemPrompt(systemPrompt)
                            .messages(messages)
                            .tools(llmTools.isEmpty() ? null : llmTools)
                            .thinking(thinkingConfig)
                            .build();

                    checkTimeout(runPid, LocalDateTime.now());
                    LlmChatResponse response = LlmResponseGuard.requireContent(
                            provider.chat(request, config.getApiKey(), config.getBaseUrl()),
                            "ACP plan step");
                    totalInputTokens += response.getInputTokens();
                    totalOutputTokens += response.getOutputTokens();
                    totalCacheCreationTokens += response.getCacheCreationInputTokens();
                    totalCacheReadTokens += response.getCacheReadInputTokens();
                    totalCost = provider.estimateCost(model, totalInputTokens, totalOutputTokens,
                            totalCacheCreationTokens, totalCacheReadTokens);

                    String failure = totalCost > costLimit ? "BUDGET_EXCEEDED"
                            : "tool_use".equals(response.getStopReason()) ? null
                            : terminalFailure(response, toolCallLog.subList(firstCall, toolCallLog.size()), step.getToolCode());
                    if (failure == null && "end_turn".equals(response.getStopReason())
                            && step.getRequiredOperation() != null && toolCallLog.size() == firstCall) {
                        failure = "PARTIAL: missing " + step.getRequiredOperation() + " receipt";
                    }
                    if (failure != null) {
                        step.setStatus(AgentPlanStep.StepStatus.FAILED);
                        step.setFinishedAt(LocalDateTime.now());
                        step.setDurationMs(System.currentTimeMillis() - stepStart);
                        step.setError(failure);
                        step.setOutput(Map.of("status", "failed", "error", failure));
                        persistPlan(tenantId, runPid, plan, i, "step_failed");
                        break;
                    }
                    if ("tool_use".equals(response.getStopReason())) {
                        List<Object> assistantContent = new ArrayList<>();
                        List<Object> toolResults = new ArrayList<>();

                        ToolBlockBatch batch = collectToolBlocks(response, assistantContent);
                        lastTextResponse = batch.lastText != null ? batch.lastText : lastTextResponse;

                        checkTimeout(runPid, LocalDateTime.now());
                        List<ToolResult> results = window.search(batch.toolBlocks);
                        if (results == null) results = processToolUseBlocksParallel(
                                batch.toolBlocks, visible, tenantId, runPid, taskPid, agentCode, traceCtx);

                        for (int k = 0; k < results.size(); k++) {
                            ToolResult tr = results.get(k);
                            toolResults.add(Map.of("type", "tool_result", "tool_use_id", tr.toolUseId(), "content", contextResult(tr.result(), tr.toolUseId())));
                            if (window.isSearch(tr.name())) continue;
                            toolCallLog.add(Map.of("toolUseId", tr.toolUseId(), "tool", tr.name(),
                                    "input", batch.toolBlocks.get(k).getInput(),
                                    "output", tr.result(),
                                    "step", i));
                        }
                        if (results.stream().anyMatch(this::unverifiedCommand)) {
                            step.setStatus(AgentPlanStep.StepStatus.FAILED);
                            step.setError("PARTIAL: unverified command, review prior actions");
                            step.setFinishedAt(LocalDateTime.now());
                            step.setDurationMs(System.currentTimeMillis() - stepStart);
                            step.setOutput(Map.of("status", "failed", "error", step.getError()));
                            persistPlan(tenantId, runPid, plan, i, "step_failed");
                            break;
                        }
                        messages.add(LlmChatRequest.Message.builder().role("assistant").content(assistantContent).build());
                        messages.add(LlmChatRequest.Message.builder().role("user").content(toolResults).build());
                    } else {
                        lastTextResponse = finalText(response);
                        reachedFinalAnswer = true;
                        break;
                    }
                }
                if (step.getStatus() == AgentPlanStep.StepStatus.FAILED) break;
                if (!reachedFinalAnswer) {
                    throw new IllegalStateException("Tool loop exceeded maximum rounds for plan step " + i);
                }

                step.setStatus(AgentPlanStep.StepStatus.COMPLETED);
                step.setResult(truncate(lastTextResponse, 200));
                step.setFinishedAt(LocalDateTime.now());
                step.setDurationMs(System.currentTimeMillis() - stepStart);
                Map<String, Object> outSummary = new java.util.LinkedHashMap<>();
                outSummary.put("status", "success");
                outSummary.put("text", truncate(lastTextResponse, 200));
                // Keep references independent of the truncated human summary across pauses.
                var references = recordReferences(toolCallLog.subList(firstCall, toolCallLog.size()), objectMapper);
                if (!references.isEmpty()) outSummary.put("recordReferences", references);
                step.setOutput(outSummary);

                persistPlan(tenantId, runPid, plan, i + 1, "step_completed");

            } catch (AgentApprovalPendingException e) {
                checkpointApproval(step, plan, i, tenantId, runPid, stepStart, e);
                throw e;
            } catch (Exception e) {
                step.setStatus(AgentPlanStep.StepStatus.FAILED);
                step.setError(e.getMessage());
                step.setFinishedAt(LocalDateTime.now());
                step.setDurationMs(System.currentTimeMillis() - stepStart);
                Map<String, Object> failSummary = new java.util.LinkedHashMap<>();
                failSummary.put("status", "failed");
                failSummary.put("error", truncate(e.getMessage(), 200));
                step.setOutput(failSummary);

                // Attempt adaptive re-planning. H.3: thinkingConfig is now
                // resolved per-step (skill overlay applied above), so the
                // replan LLM call inherits the failed step's skill-level
                // thinking budget — not a hoisted agent-only value.
                boolean replanned = !(e instanceof java.util.concurrent.CancellationException)
                        && attemptReplan(plan, i, e.getMessage(), provider, config, model, systemPrompt, tools, messages, thinkingConfig);
                if (!replanned) {
                    persistPlan(tenantId, runPid, plan, i, "step_failed");
                    throw e;
                }
                log.info("Re-planned after step {} failure, {} steps remaining", i, plan.size() - i - 1);
                persistPlan(tenantId, runPid, plan, i + 1, "replanned");
            }
        }

        updateRunToolCalls(runPid, toolCallLog);

        AgentRunService.AgentLoopResult result = new AgentRunService.AgentLoopResult();
        result.success = !plan.isEmpty() && plan.stream().allMatch(s -> s.getStatus() == AgentPlanStep.StepStatus.COMPLETED);
        if (result.success && startStep == 0 && toolCallLog.isEmpty() && businessIntent()) {
            result.success = false;
            result.failureReason = "PARTIAL: missing business receipt";
            lastTextResponse = null;
        } else if (!result.success) {
            result.failureReason = plan.stream().filter(s -> s.getStatus() == AgentPlanStep.StepStatus.FAILED)
                    .map(AgentPlanStep::getError).filter(java.util.Objects::nonNull).findFirst().orElse("PARTIAL");
            lastTextResponse = null;
        }
        result.totalInputTokens = totalInputTokens;
        result.totalOutputTokens = totalOutputTokens;
        result.totalCost = totalCost;
        result.lastResponse = lastTextResponse;
        return result;
        } finally {
            StepContext.clear();
        }
    }

    // =========================================================================
    // Replan
    // =========================================================================

    boolean attemptReplan(List<AgentPlanStep> plan, int failedStepIndex, String errorMessage,
                           LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                           String model, String systemPrompt, List<AgentToolDefinition> tools,
                           List<LlmChatRequest.Message> messages,
                           LlmChatRequest.ThinkingConfig thinkingConfig) {
        String remaining = plan.subList(failedStepIndex + 1, plan.size()).stream()
                .map(AgentPlanStep::getDescription).collect(Collectors.joining("\n- ", "- ", ""));
        String replanPrompt = "## Re-Planning Required\nStep " + failedStepIndex + " failed: " + errorMessage
                + "\n\nRemaining steps were:\n" + remaining
                + "\n\nProvide a revised JSON array of steps for the remaining work. Empty array [] if cannot continue.";

        try {
            LlmChatRequest req = LlmChatRequest.builder()
                    .model(model).systemPrompt(systemPrompt)
                    .messages(List.of(LlmChatRequest.Message.builder().role("user").content(replanPrompt).build()))
                    .maxTokens(2000)
                    // Replanning is exactly the kind of multi-hop reasoning that
                    // benefits most from Extended Thinking — let the same agent
                    // knob flow through.
                    .thinking(thinkingConfig).build();

            LlmChatResponse resp = LlmResponseGuard.requireCompleteContent(
                    provider.chat(req, config.getApiKey(), config.getBaseUrl()),
                    "ACP replan");
            String content = resp.getContent().stream()
                    .filter(b -> "text".equals(b.getType()))
                    .map(LlmChatResponse.ContentBlock::getText)
                    .collect(Collectors.joining());

            String jsonStr = extractJsonArray(content);
            if (jsonStr != null) {
                List<Map<String, Object>> rawSteps = objectMapper.readValue(jsonStr, new TypeReference<>() {});
                if (rawSteps.isEmpty()) return false;
                while (plan.size() > failedStepIndex + 1) plan.remove(plan.size() - 1);
                int baseIndex = failedStepIndex + 1;
                for (int j = 0; j < rawSteps.size(); j++) {
                    Map<String, Object> raw = rawSteps.get(j);
                    AgentPlanStep newStep = new AgentPlanStep(baseIndex + j, (String) raw.get("description"));
                    newStep.setToolCode((String) raw.get("toolCode"));
                    newStep.setRequiresApproval(Boolean.TRUE.equals(raw.get("requiresApproval")));
                    plan.add(newStep);
                }
                return true;
            }
        } catch (Exception e) {
            log.warn("Re-planning failed: {}", e.getMessage());
        }
        return false;
    }

    // =========================================================================
    // Helper methods
    // =========================================================================

    static Map<String, String> recordReferences(List<Map<String, Object>> calls, ObjectMapper mapper) {
        Map<String, String> references = new java.util.LinkedHashMap<>();
        for (var call : calls) {
            if (!(call.get("tool") instanceof String tool) || !tool.matches("get:[a-zA-Z0-9_]{1,96}")
                    || !(call.get("output") instanceof String raw) || !ToolResultOutcome.isSuccess(raw, mapper)) continue;
            try {
                var record = mapper.readTree(raw).path("record");
                if (!record.isObject()) continue;
                record.fields().forEachRemaining(field -> {
                    String key = field.getKey();
                    String value = field.getValue().asText("");
                    if (references.size() < 24 && key.matches("pid|[a-zA-Z0-9_]{1,96}_id")
                            && value.matches("[0-9A-HJKMNP-TV-Z]{26}")) {
                        references.put(tool + "." + key, value);
                    }
                });
            } catch (com.fasterxml.jackson.core.JsonProcessingException ignored) {
                // Non-JSON tool responses have no structured references.
            }
        }
        return references;
    }

    String buildStepContext(List<AgentPlanStep> plan, int currentIndex) {
        StringBuilder sb = new StringBuilder("## Execution Progress\n");
        for (int i = 0; i < plan.size(); i++) {
            AgentPlanStep s = plan.get(i);
            String mark = i < currentIndex ? "x" : (i == currentIndex ? ">" : " ");
            sb.append(String.format("[%s] Step %d: %s", mark, i, s.getDescription()));
            if (s.getResult() != null) sb.append(" — ").append(s.getResult());
            if (i < currentIndex && s.getStatus() == AgentPlanStep.StepStatus.COMPLETED
                    && s.getOutput() != null && s.getOutput().get("recordReferences") instanceof Map<?, ?> refs) {
                sb.append("\nUse these recordPid values for tool arguments only. Never display them or use business codes as recordPid: ")
                        .append(refs);
            }
            sb.append("\n");
        }
        return sb.toString();
    }

    String truncate(String text, int maxLen) {
        return text != null && text.length() > maxLen ? text.substring(0, maxLen) + "..." : text;
    }

    void checkTimeout(String runPid, LocalDateTime startedAt) {
        LocalDateTime now = LocalDateTime.now();
        try {
            // pid is selected alongside deliberately. A projection of only a NULL
            // column comes back as a null row map, so `rows.get(0).get(...)` threw
            // a NullPointerException for any run without a deadline — and because
            // the catch below rethrows RuntimeException untouched, that surfaced
            // as though the run had timed out. The `!= null` guard shows the author
            // expected the null; it was written against the wrong shape.
            String sql = "SELECT pid, timeout_at, run_status FROM ab_agent_run WHERE pid = #{params.runPid}";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, Map.of("runPid", runPid));
            if (!rows.isEmpty() && rows.get(0) != null && "cancelled".equals(rows.get(0).get("run_status"))) {
                throw new java.util.concurrent.CancellationException("Run cancelled");
            }
            if (!rows.isEmpty() && rows.get(0) != null && rows.get(0).get("timeout_at") != null) {
                Object timeoutAtObj = rows.get(0).get("timeout_at");
                LocalDateTime timeoutAt;
                if (timeoutAtObj instanceof java.sql.Timestamp ts) {
                    timeoutAt = ts.toLocalDateTime();
                } else if (timeoutAtObj instanceof LocalDateTime ldt) {
                    timeoutAt = ldt;
                } else {
                    return;
                }
                if (now.isAfter(timeoutAt)) {
                    throw new RuntimeException("Run " + runPid + " exceeded timeout. Started: " + startedAt + ", Timeout: " + timeoutAt);
                }
            }
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception ignored) {}
    }

    // =========================================================================
    // Private helpers for ACP step-loop execution.
    // =========================================================================

    /**
     * Pull the agent-level Extended Thinking knob out of {@code agentDef.execution_config}
     * (a JSONB-as-string column on {@code ab_agent_definition}). Returns
     * {@code null} when the agent does not opt in — matching the
     * {@link com.auraboot.framework.agent.dto.LlmChatRequest} contract that
     * absent thinking equals "do not transmit a thinking field".
     *
     * <p>Recognised keys (mirrors the AgentTemplateSeeder convention from plan §2.4):
     * <ul>
     *   <li>{@code thinking_enabled}: boolean, defaults to false</li>
     *   <li>{@code thinking_budget_tokens}: int, defaults to 10_000 when enabled</li>
     * </ul>
     *
     * <p>This single-arg overload is preserved for back-compat — F.2 wiring
     * uses {@link #resolveThinkingConfig(Map, Map)} which adds skill-level
     * merge.
     */
    LlmChatRequest.ThinkingConfig resolveThinkingConfig(Map<String, Object> agentDef) {
        return resolveThinkingConfig(agentDef, null);
    }

    /**
     * F.2 wiring: resolve Extended Thinking config by merging
     * {@code skillDef.execution_config} on top of {@code agentDef.execution_config}
     * (skill keys override agent keys when both present). When
     * {@code skillDef} is {@code null} or carries no {@code execution_config},
     * behavior is identical to the single-arg overload (back-compat).
     *
     * <p>Both inputs are JSONB-as-string in production (loaded via
     * {@code DynamicDataMapper} from {@code ab_agent_definition} /
     * {@code ab_agent_skill}) but unit tests may pass pre-parsed {@code Map}
     * — both shapes are accepted.
     */
    @SuppressWarnings("unchecked")
    LlmChatRequest.ThinkingConfig resolveThinkingConfig(Map<String, Object> agentDef,
                                                         Map<String, Object> skillDef) {
        Map<String, Object> agentCfg = parseExecutionConfig(agentDef);
        Map<String, Object> skillCfg = parseExecutionConfig(skillDef);

        // Merge: agent keys form the base, skill keys overlay. Both maps may
        // be null/empty — we only allocate when at least one carried data.
        if (agentCfg == null && skillCfg == null) return null;
        Map<String, Object> merged = new HashMap<>();
        if (agentCfg != null) merged.putAll(agentCfg);
        if (skillCfg != null) merged.putAll(skillCfg);

        Object enabled = merged.get("thinking_enabled");
        if (!(enabled instanceof Boolean) || !(Boolean) enabled) {
            return null;
        }

        int budget = 10_000;
        Object budgetObj = merged.get("thinking_budget_tokens");
        if (budgetObj instanceof Number n) {
            int parsed = n.intValue();
            if (parsed > 0) budget = parsed;
        }
        return LlmChatRequest.ThinkingConfig.builder()
                .enabled(true)
                .budgetTokens(budget)
                .build();
    }

    /**
     * Look up the skill row Map for a given plan step. Resolution order:
     * <ol>
     *   <li>{@code step.skillCode}</li>
     *   <li>{@code step.toolCode} (treated as skill alias — same fallback
     *       executePlanSteps uses for {@code skillCode}/{@code input})</li>
     * </ol>
     * Returns {@code null} when the map is null/empty, the step carries
     * neither code, or the code is not present in the map. Callers must
     * handle {@code null} as "no skill overlay" (agent-only resolution).
     */
    private Map<String, Object> lookupSkillForStep(AgentPlanStep step,
                                                    Map<String, Map<String, Object>> skillByCode) {
        if (skillByCode == null || skillByCode.isEmpty() || step == null) return null;
        String code = step.getSkillCode();
        if (code == null || code.isBlank()) {
            code = step.getToolCode();
        }
        if (code == null || code.isBlank()) return null;
        return skillByCode.get(code);
    }

    /**
     * Parse the {@code execution_config} JSONB column off an agent-def or
     * skill-def row Map. Returns {@code null} when the row is missing,
     * lacks the column, or carries unparseable JSON.
     *
     * <p>JDBC drivers vary in how they expose JSONB:
     *   <ul>
     *     <li>PostgreSQL JDBC returns {@code org.postgresql.util.PGobject}
     *         (toString yields the JSON text).</li>
     *     <li>Some MyBatis typehandlers pre-parse it to a Map.</li>
     *     <li>Plain VARCHAR columns surface as String.</li>
     *   </ul>
     * We accept all three so the same row payload works whether it came
     * from {@code DynamicDataMapper}, {@code JdbcTemplate}, or a hand-built
     * Map in a unit test.
     */
    @SuppressWarnings("unchecked")
    private Map<String, Object> parseExecutionConfig(Map<String, Object> row) {
        if (row == null) return null;
        Object raw = row.get("execution_config");
        if (raw == null) return null;
        if (raw instanceof Map) {
            return (Map<String, Object>) raw;
        }
        String json;
        if (raw instanceof String s) {
            json = s;
        } else if ("org.postgresql.util.PGobject".equals(raw.getClass().getName())) {
            // Use reflection-free toString() to avoid hard-coupling this
            // module to the PostgreSQL driver — JDBC only guarantees toString().
            json = raw.toString();
        } else {
            json = raw.toString();
        }
        if (json == null || json.isBlank() || "null".equals(json.trim())) {
            return null;
        }
        try {
            return objectMapper.readValue(json, Map.class);
        } catch (Exception e) {
            log.debug("Ignoring malformed execution_config JSON: {}", e.getMessage());
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> parseJsonSafe(String json) {
        if (json == null || json.isBlank()) return null;
        try {
            return objectMapper.readValue(json, Map.class);
        } catch (Exception e) {
            return null;
        }
    }

    private String extractJsonArray(String text) {
        if (text == null) return null;
        int codeStart = text.indexOf("```json");
        if (codeStart >= 0) {
            int jsonStart = text.indexOf('[', codeStart);
            int jsonEnd = text.lastIndexOf(']');
            if (jsonStart >= 0 && jsonEnd > jsonStart) return text.substring(jsonStart, jsonEnd + 1);
        }
        int start = text.indexOf('[');
        int end = text.lastIndexOf(']');
        if (start >= 0 && end > start) return text.substring(start, end + 1);
        return null;
    }

    private void persistPlan(Long tenantId, String runPid, List<AgentPlanStep> plan, int currentStep, String reason) {
        try {
            String planJson = objectMapper.writeValueAsString(plan);
            Map<String, Object> data = new HashMap<>();
            data.put("execution_plan", planJson);
            data.put("current_step", currentStep);
            data.put("updated_at", LocalDateTime.now());
            int updated = dynamicDataMapper.updateWithJsonb("ab_agent_run", data, Map.of("pid", runPid),
                    Set.of("execution_plan"));
            if (updated <= 0) {
                throw new IllegalStateException(
                        "Plan persistence failed for runPid=" + runPid + ": run row was not updated");
            }
            checkpointStore.recordPlanCheckpoint(tenantId, runPid, currentStep, plan, reason);
        } catch (IllegalStateException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("Plan persistence failed for runPid=" + runPid, e);
        }
    }

    private void updateRunToolCalls(String runPid, List<Map<String, Object>> toolCallLog) {
        try {
            String json = objectMapper.writeValueAsString(toolCallLog);
            dynamicDataMapper.update("ab_agent_run", Map.of("tool_calls", json, "updated_at", LocalDateTime.now()),
                    Map.of("pid", runPid));
        } catch (Exception e) {
            log.error("Failed to update tool_calls: {}", e.getMessage());
        }
    }

    // =========================================================================
    // ACP P0-5 Parallel Tool Calls
    // =========================================================================

    /** Result of one tool execution, in original LLM block order. */
    record ToolResult(String toolUseId, String name, String result) {}

    /** Tool-use blocks extracted from a single LLM response, plus assistant text echo. */
    static final class ToolBlockBatch {
        final List<LlmChatResponse.ContentBlock> toolBlocks = new ArrayList<>();
        String lastText;
    }

    /**
     * Walk the LLM response once: collect tool_use blocks for execution and
     * mirror the entire assistant turn (text + tool_use) into {@code assistantContent}
     * so the conversation history stays exact.
     */
    ToolBlockBatch collectToolBlocks(LlmChatResponse response, List<Object> assistantContent) {
        ToolBlockBatch batch = new ToolBlockBatch();
        for (LlmChatResponse.ContentBlock block : response.getContent()) {
            if ("text".equals(block.getType())) {
                assistantContent.add(Map.of("type", "text", "text", block.getText()));
                batch.lastText = block.getText();
            } else if ("tool_use".equals(block.getType())) {
                assistantContent.add(Map.of(
                        "type", "tool_use",
                        "id", block.getId(),
                        "name", block.getName(),
                        "input", block.getInput()));
                batch.toolBlocks.add(block);
            }
        }
        return batch;
    }

    /**
     * Execute a batch of tool_use blocks, parallel where safe.
     *
     * <p>Policy:
     * <ul>
     *   <li>If parallel disabled or batch ≤ 1 → fully serial path (legacy semantics).</li>
     *   <li>If batch size > {@code parallel.maxFanout} → reject the whole batch
     *       and surface an error message back to the LLM for every block. This
     *       feeds back into the next loop iteration so the LLM can retry with
     *       fewer concurrent tool calls. Refusing to silently degrade keeps
     *       executor / DB pool from being overwhelmed by runaway agents.</li>
     *   <li>Otherwise: split into approval-required vs parallel-eligible. Approval
     *       blocks run serially first (an approval pending throws and short-circuits
     *       the run; we cannot let other tools run while a human is being asked
     *       to consent to a different one). Remaining blocks dispatch to
     *       {@code asyncTaskExecutor} and join via {@link CompletableFuture#allOf}.</li>
     * </ul>
     *
     * <p>Results are returned in the SAME order as {@code toolBlocks} — LLM
     * message ordering is contract-sensitive (Anthropic / OpenAI both expect
     * tool_result blocks to align with tool_use ids). CompletableFuture finish
     * order is irrelevant; we collect by index.
     *
     * <p>{@code MetaContext} (tenant/user) is auto-propagated by
     * {@link com.auraboot.framework.event.config.TenantAwareTaskDecorator}. The
     * StepContext parallel coordinates are set inside each lambda explicitly.
     */
    List<ToolResult> processToolUseBlocksParallel(List<LlmChatResponse.ContentBlock> toolBlocks,
                                                   List<AgentToolDefinition> tools,
                                                   Long tenantId, String runPid, String taskPid, String agentCode,
                                                   TraceContext traceCtx) {
        ToolResult[] results = new ToolResult[toolBlocks.size()];

        if (toolBlocks.isEmpty()) {
            return List.of();
        }

        // P0-5 metric: record the LLM's raw tool-emission shape. Recorded once
        // per dispatched batch BEFORE any fanout/serial branching so the
        // histogram captures rejected and serial batches too — operators tuning
        // max-fanout need to see the full distribution, not just the parallel
        // subset that survived the cap.
        parallelToolMetrics.recordFanout(tenantId, toolBlocks.size());

        // AgentProperties.parallel is eagerly initialised in the @Data POJO
        // (see AgentProperties.java field initializer = new Parallel()) so the
        // reference is never null in production. No defensive null guard.
        AgentProperties.Parallel cfg = agentProperties.getParallel();
        boolean parallelEnabled = cfg.isEnabled();
        int maxFanout = cfg.getMaxFanout();
        long totalTimeoutMs = cfg.getTotalTimeoutMs();

        // Fanout guard: reject and report back to LLM. The LLM should reduce
        // the batch on retry. We deliberately do NOT degrade to serial because
        // a runaway 50-tool batch served serially is a worse failure mode.
        //
        // M3 fix: emit a structured JSON ToolResult for every tool_use_id so
        // the LLM (and any frontend rendering tool errors) can recognise this
        // as a single batch-level rejection rather than N independent failures.
        if (toolBlocks.size() > maxFanout) {
            // P0-5 metric: one increment per rejected batch (not per tool).
            parallelToolMetrics.recordRejected(tenantId);
            String errJson = buildFanoutExceededJson(toolBlocks.size(), maxFanout);
            log.warn("Parallel fanout rejected: run={}, fanout={}, max={}", runPid, toolBlocks.size(), maxFanout);
            for (int i = 0; i < toolBlocks.size(); i++) {
                LlmChatResponse.ContentBlock b = toolBlocks.get(i);
                results[i] = new ToolResult(b.getId(), b.getName(), errJson);
            }
            return Arrays.asList(results);
        }

        // DSL commands need the original step index for request deduplication. Keep a mixed
        // batch on the owner thread so no later write can race an inconclusive receipt.
        boolean hasCommand = toolBlocks.stream().map(b -> findToolDef(tools, b.getName()))
                .anyMatch(t -> t != null && "dsl_command".equals(t.getToolType()));
        if (!parallelEnabled || toolBlocks.size() == 1 || hasCommand) {
            List<Integer> order = new ArrayList<>();
            for (int i = 0; i < toolBlocks.size(); i++) order.add(i);
            order.sort(java.util.Comparator.comparing(i -> !approvalFirst(findToolDef(tools, toolBlocks.get(i).getName()))));
            boolean stop = false;
            for (int i : order) {
                LlmChatResponse.ContentBlock b = toolBlocks.get(i);
                if (stop) {
                    results[i] = new ToolResult(b.getId(), b.getName(), "Error: not executed after unverified command");
                    continue;
                }
                String r = toolLoopService.executeToolCall(tenantId, runPid, taskPid, agentCode,
                        b.getName(), b.getInput(), tools, traceCtx);
                throwIfApprovalRequiredToolResult(r, b.getName(), b.getInput(), tenantId, runPid, taskPid, tools);
                results[i] = new ToolResult(b.getId(), b.getName(), r);
                stop = unverifiedCommand(results[i]);
            }
            return Arrays.asList(results);
        }

        // Split: approval-required (serial-first) vs eligible-for-parallel.
        // We preserve original index so result placement stays deterministic.
        List<Integer> approvalIdx = new ArrayList<>();
        List<Integer> parallelIdx = new ArrayList<>();
        for (int i = 0; i < toolBlocks.size(); i++) {
            LlmChatResponse.ContentBlock b = toolBlocks.get(i);
            AgentToolDefinition def = findToolDef(tools, b.getName());
            if (approvalFirst(def)) {
                approvalIdx.add(i);
            } else {
                parallelIdx.add(i);
            }
        }

        // 1) Run approval-required tools serially FIRST. If any throws an
        //    AgentApprovalPendingException the run halts here — we must not
        //    let other tools fire while the human is still deciding.
        for (int i : approvalIdx) {
            LlmChatResponse.ContentBlock b = toolBlocks.get(i);
            String r = toolLoopService.executeToolCall(tenantId, runPid, taskPid, agentCode,
                    b.getName(), b.getInput(), tools, traceCtx);
            throwIfApprovalRequiredToolResult(r, b.getName(), b.getInput(), tenantId, runPid, taskPid, tools);
            results[i] = new ToolResult(b.getId(), b.getName(), r);
        }

        // 2) Dispatch the rest concurrently. ULID groupId stamps every Action
        //    so audits can reconstruct "these N tool calls came from the same
        //    LLM batch".
        if (parallelIdx.size() == 1) {
            int i = parallelIdx.get(0);
            LlmChatResponse.ContentBlock b = toolBlocks.get(i);
            String r = toolLoopService.executeToolCall(tenantId, runPid, taskPid, agentCode,
                    b.getName(), b.getInput(), tools, traceCtx);
            throwIfApprovalRequiredToolResult(r, b.getName(), b.getInput(), tenantId, runPid, taskPid, tools);
            results[i] = new ToolResult(b.getId(), b.getName(), r);
        } else if (!parallelIdx.isEmpty()) {
            String groupId = UniqueIdGenerator.generate();
            log.debug("Parallel tool batch: run={}, group={}, fanout={}", runPid, groupId, parallelIdx.size());

            // P0-5 metric: per-tool wall-clock duration captured inside each
            // worker lambda so the post-batch max-latency observation reflects
            // the actual slowest tool, not the join overhead. Indexed by
            // parallel-position (pos) — distinct from result-slot which uses
            // original block index.
            long[] durations = new long[parallelIdx.size()];

            List<CompletableFuture<Void>> futures = new ArrayList<>(parallelIdx.size());
            for (int pos = 0; pos < parallelIdx.size(); pos++) {
                final int slot = parallelIdx.get(pos);
                final int parallelIndex = pos;
                LlmChatResponse.ContentBlock b = toolBlocks.get(slot);
                CompletableFuture<Void> f = CompletableFuture.runAsync(() -> {
                    // StepContext is intentionally NOT auto-propagated by
                    // TenantAwareTaskDecorator (it is single-purpose).
                    // Set parallel coords here so ActionRecorder stamps them.
                    StepContext.setParallel(groupId, parallelIndex);
                    long t0 = System.currentTimeMillis();
                    try {
                        String r = toolLoopService.executeToolCall(tenantId, runPid, taskPid, agentCode,
                                b.getName(), b.getInput(), tools, traceCtx);
                        results[slot] = new ToolResult(b.getId(), b.getName(), r);
                    } catch (Throwable t) {
                        // ToolLoopService.executeToolCall is supposed to swallow
                        // and return a String "Error: ..." but we defend in depth
                        // so one tool's blowup never breaks the batch.
                        log.warn("Parallel tool {} failed: {}", b.getName(), t.getMessage());
                        results[slot] = new ToolResult(b.getId(), b.getName(),
                                "Error: " + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
                    } finally {
                        durations[parallelIndex] = System.currentTimeMillis() - t0;
                        StepContext.clearParallel();
                    }
                }, asyncTaskExecutor);
                futures.add(f);
            }

            try {
                CompletableFuture<?>[] batch = futures.toArray(CompletableFuture<?>[]::new);
                CompletableFuture.allOf(batch)
                        .get(totalTimeoutMs, TimeUnit.MILLISECONDS);
                // P0-5 metric: emit max per-tool latency on the happy path. We
                // report max(duration) rather than sum because the user-perceived
                // wall clock of a parallel batch is the slowest tool, not the
                // total CPU work.
                long maxMs = 0;
                for (long d : durations) {
                    if (d > maxMs) maxMs = d;
                }
                parallelToolMetrics.recordMaxLatency(tenantId, maxMs);
            } catch (TimeoutException te) {
                // P0-5 metric: one increment per batch that hit totalTimeoutMs.
                parallelToolMetrics.recordTimeout(tenantId);
                log.warn("Parallel tool batch timed out after {}ms: run={}, group={}", totalTimeoutMs, runPid, groupId);
                // M5 fix: cancel still-running futures so worker threads do not
                // continue chewing connections / per-tool 60s timeouts after we
                // have already given up on the batch. cancel(true) interrupts
                // the worker; ToolLoopService boundary returns "Error: ..." on
                // catch, so we still leave the audit trail consistent.
                for (CompletableFuture<Void> f : futures) {
                    if (!f.isDone()) {
                        f.cancel(true);
                    }
                }
                for (int i : parallelIdx) {
                    if (results[i] == null) {
                        LlmChatResponse.ContentBlock b = toolBlocks.get(i);
                        results[i] = new ToolResult(b.getId(), b.getName(),
                                "Error: tool batch timed out after " + totalTimeoutMs + "ms");
                    }
                }
            } catch (Exception e) {
                log.error("Parallel tool batch failed: run={}, group={}, err={}", runPid, groupId, e.getMessage());
                for (int i : parallelIdx) {
                    if (results[i] == null) {
                        LlmChatResponse.ContentBlock b = toolBlocks.get(i);
                        results[i] = new ToolResult(b.getId(), b.getName(),
                                "Error: parallel batch failure — " + e.getMessage());
                    }
                }
            }
        }

        for (int i = 0; i < results.length; i++) {
            ToolResult result = results[i];
            if (result != null) {
                throwIfApprovalRequiredToolResult(result.result(), result.name(), toolBlocks.get(i).getInput(),
                        tenantId, runPid, taskPid, tools);
            }
        }
        return Arrays.asList(results);
    }

    @SuppressWarnings("unchecked")
    private boolean resumeApprovedToolStep(AgentPlanStep step,
                                           List<AgentPlanStep> plan,
                                           int stepIndex,
                                           Long tenantId,
                                           String runPid,
                                           String taskPid,
                                           String agentCode,
                                           List<AgentToolDefinition> tools,
                                           TraceContext traceCtx,
                                           List<Map<String, Object>> toolCallLog) {
        Map<String, Object> output = step.getOutput();
        if (output == null) {
            return false;
        }
        Object rawToolName = output.get("approvalToolName");
        String toolName = rawToolName != null ? String.valueOf(rawToolName) : null;
        if (toolName == null || toolName.isBlank()) {
            return false;
        }
        Object rawInput = output.get("approvalInput");
        Map<String, Object> approvedInput = rawInput instanceof Map<?, ?> rawMap
                ? (Map<String, Object>) rawMap
                : Map.of();

        long started = System.currentTimeMillis();
        step.setStatus(AgentPlanStep.StepStatus.RUNNING);
        step.setStartedAt(LocalDateTime.now());
        String previewToken = output.get("approvalPreviewToken") instanceof String token ? token : null;
        String approvalPid = output.get("approvalPid") instanceof String pid ? pid : null;
        String result = previewToken != null && !previewToken.isBlank()
                ? toolLoopService.confirmAuraBotSkill(tenantId, runPid, taskPid, agentCode,
                        toolName, approvedInput, tools, previewToken, traceCtx)
                : toolLoopService.executeApprovedToolCall(tenantId, runPid, taskPid, agentCode,
                        toolName, approvedInput, tools, traceCtx, approvalPid);
        throwIfApprovalRequiredToolResult(result, toolName, approvedInput, tenantId, runPid, taskPid, tools);
        if (!ToolResultOutcome.isSuccess(result, objectMapper)) {
            String failure = "Approved tool execution failed: " + toolName;
            step.setStatus(AgentPlanStep.StepStatus.FAILED);
            step.setError(failure);
            step.setResult(truncate(result, 200));
            step.setFinishedAt(LocalDateTime.now());
            step.setDurationMs(System.currentTimeMillis() - started);
            Map<String, Object> failed = new LinkedHashMap<>(output);
            failed.put("status", "failed");
            failed.put("result", truncate(result, 200));
            step.setOutput(failed);
            persistPlan(tenantId, runPid, plan, stepIndex, "approval_tool_failed");
            throw new IllegalStateException(failure);
        }

        step.setStatus(AgentPlanStep.StepStatus.COMPLETED);
        step.setError(null);
        step.setResult(truncate(result, 200));
        step.setFinishedAt(LocalDateTime.now());
        step.setDurationMs(System.currentTimeMillis() - started);
        Map<String, Object> success = new LinkedHashMap<>();
        success.put("status", "success");
        success.put("approvalPid", output.get("approvalPid"));
        success.put("approvalToolName", toolName);
        success.put("result", truncate(result, 200));
        step.setOutput(success);

        toolCallLog.add(Map.of(
                "tool", toolName,
                "input", approvedInput,
                "output", result,
                "step", stepIndex,
                "resumedApproval", true));
        return true;
    }

    private void throwIfApprovalRequiredToolResult(String rawResult, String toolName, Map<String, Object> input,
                                                    Long tenantId, String runPid, String taskPid,
                                                    List<AgentToolDefinition> tools) {
        if (rawResult == null || rawResult.isBlank()) {
            return;
        }
        String trimmed = rawResult.trim();
        if (!trimmed.startsWith("{")) {
            return;
        }
        try {
            Map<String, Object> parsed = objectMapper.readValue(trimmed, new TypeReference<>() {});
            if (!Boolean.TRUE.equals(parsed.get("approvalRequired"))) {
                return;
            }
            String message = String.valueOf(parsed.getOrDefault("message",
                    parsed.getOrDefault("error", "Tool requires human approval.")));
            Object rawPid = parsed.get("approvalPid");
            String approvalPid = rawPid != null ? String.valueOf(rawPid) : null;
            String previewToken = parsed.get("previewToken") instanceof String token ? token : null;
            Map<String, Object> review = new LinkedHashMap<>();
            AgentToolDefinition definition = findToolDef(tools, toolName);
            if ((approvalPid == null || approvalPid.isBlank()) && previewToken != null && !previewToken.isBlank()
                    && definition != null && "AURABOT_SKILL".equals(definition.getToolType()) && input != null) {
                // Convert the already validated preview to the existing durable approval ledger.
                // The grant binds the exact original input; the preview is consumed only on resume.
                approvalPid = approvalGate.checkAndRequestApproval(tenantId, runPid, taskPid, toolName,
                        "Review skill operation", input, true);
                if (approvalPid == null || approvalPid.isBlank()) {
                    throw new IllegalStateException("Skill preview requires a pending durable approval");
                }
                review.put("_aurabot_skill", true);
                review.put("skillName", parsed.getOrDefault("skillName", toolName));
                review.put("riskLevel", parsed.getOrDefault("riskLevel", "HIGH"));
                Map<String, Object> preview = new LinkedHashMap<>();
                if (parsed.get("preview") instanceof Map<?, ?> fields) {
                    fields.forEach((key, value) -> preview.put(String.valueOf(key), value));
                }
                preview.put("input", input);
                review.put("preview", preview);
            }
            if (approvalPid == null || approvalPid.isBlank()) throw new IllegalStateException(message);
            throw new AgentApprovalPendingException(approvalPid, message, toolName, input, previewToken, review);
        } catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
            log.debug("Tool result is not a JSON approval envelope");
        }
    }

    private void checkpointApproval(AgentPlanStep step, List<AgentPlanStep> plan, int index,
                            Long tenantId, String runPid, long started, AgentApprovalPendingException e) {
        step.setStatus(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        step.setError(e.getMessage());
        step.setFinishedAt(LocalDateTime.now());
        step.setDurationMs(System.currentTimeMillis() - started);
        Map<String, Object> approvalSummary = new java.util.LinkedHashMap<>();
        approvalSummary.put("status", "approval_pending");
        approvalSummary.put("approvalPid", e.getApprovalPid());
        approvalSummary.put("message", truncate(e.getMessage(), 200));
        if (e.getToolName() != null && !e.getToolName().isBlank()) {
            approvalSummary.put("approvalToolName", e.getToolName());
        }
        if (e.getInput() != null) {
            approvalSummary.put("approvalInput", e.getInput());
        }
        if (e.getPreviewToken() != null) approvalSummary.put("approvalPreviewToken", e.getPreviewToken());
        step.setOutput(approvalSummary);
        persistPlan(tenantId, runPid, plan, index, "approval_pending");
    }

    private AgentToolDefinition findToolDef(List<AgentToolDefinition> tools, String name) {
        if (tools == null) return null;
        for (AgentToolDefinition t : tools) {
            if (t.getName() != null && t.getName().equals(name)) return t;
        }
        return null;
    }

    /**
     * Build the structured JSON payload returned to the LLM for every tool_use_id
     * when the batch is rejected for exceeding {@code parallel.maxFanout}. Single
     * batch-level error code so the LLM (and frontend renderers) can recognise
     * this as a coordinated rejection rather than N independent tool failures.
     *
     * <p>Hand-rolled JSON keeps this method allocation-cheap and never throws
     * (ObjectMapper would require a try/catch we'd then have to swallow).
     */
    private String buildFanoutExceededJson(int fanout, int max) {
        return "{\"error\":\"batch_fanout_exceeded\","
                + "\"fanout\":" + fanout + ","
                + "\"max\":" + max + ","
                + "\"action\":\"retry_with_fewer_tools\","
                + "\"message\":\"Requested " + fanout + " tools in single turn, max is " + max
                + ". Reduce parallel tool count and retry.\"}";
    }
}

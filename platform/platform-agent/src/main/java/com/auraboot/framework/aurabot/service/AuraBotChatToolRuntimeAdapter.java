package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.agent.trace.SpanContext;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.auraboot.framework.agent.runtime.AgentExecutionState;
import com.auraboot.framework.agent.runtime.AgentRuntimeEvent;
import com.auraboot.framework.agent.runtime.ChatTurnRuntime;
import com.auraboot.framework.agent.runtime.LlmMessageTapeSupport;
import com.auraboot.framework.agent.runtime.PendingToolSnapshotFactory;
import com.auraboot.framework.agent.runtime.PendingToolStore;
import com.auraboot.framework.agent.runtime.context.AgentContextBlock;
import com.auraboot.framework.agent.runtime.context.AgentContextBundle;
import com.auraboot.framework.agent.runtime.policy.ExecutionEnvelope;
import com.auraboot.framework.agent.runtime.policy.ToolCapabilityCeiling;
import com.auraboot.framework.agent.dto.ChatMessage;
import com.auraboot.framework.common.util.LogSanitizer;
import com.auraboot.framework.conversation.ResponseSink;
import com.auraboot.framework.conversation.TurnContext;
import com.auraboot.framework.conversation.TurnOutcome;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

@Slf4j
@RequiredArgsConstructor
class AuraBotChatToolRuntimeAdapter {

    private final ChatTurnRuntime chatTurnRuntime;
    private final LlmProviderFactory llmProviderFactory;
    private final ChatToolResolver chatToolResolver;
    private final ChatToolExecutor chatToolExecutor;
    private final UserPermissionService userPermissionService;
    private final PendingToolStore pendingToolStore;
    private final PendingToolSnapshotFactory pendingToolSnapshotFactory;
    private final ObjectMapper objectMapper;
    private final ReadOnlyProfilePolicy readOnlyProfilePolicy;
    private final int maxToolRounds;
    private final AiTraceService aiTraceService;
    private final TraceContext trace;

    TurnOutcome run(TurnContext ctx,
                    String providerCode,
                    LlmProviderFactory.ProviderConfig config,
                    String model,
                    String systemPrompt,
                    List<ChatMessage> history,
                    String userMessage,
                    int maxTokens,
                    List<LlmChatRequest.Tool> tools,
                    ChatToolResolver.ResolvedTools resolved,
                    String modelCode,
                    String sessionId,
                    AgentContextBundle contextBundle,
                    ResponseSink sink) {
        LlmProvider provider = llmProviderFactory.getProvider(providerCode);
        if (provider == null) {
            String msg = "LLM provider not available: " + providerCode;
            sink.onError(msg, null);
            return new TurnOutcome.Failed(msg, null);
        }

        List<ToolDefinition> toolDefinitions = toolDefinitionsFromResolved(resolved, tools);
        List<LlmChatRequest.Message> messages = LlmMessageTapeSupport.buildTextMessages(
                history,
                ChatMessage::getRole,
                ChatMessage::getContent,
                userMessage);
        ExecutionEnvelope envelope = toolLoopEnvelope(ctx, toolDefinitions);
        return chatTurnRuntime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        ctx,
                        effectiveAgentCode(ctx),
                        provider,
                        providerCode,
                        config.getApiKey(),
                        config.getBaseUrl(),
                        "aurabot chat tool-loop",
                        model,
                        systemPrompt,
                        maxTokens,
                        messages,
                        tools,
                        toolDefinitions,
                        resolveUserGrantedRequiredPermissions(ctx, toolDefinitions),
                        null,
                        sessionId,
                        sink,
                        false,
                        false,
                        maxToolRounds,
                        null,
                        trace != null ? trace.getTraceId() : null,
                        objectMapper),
                callbacks(ctx, modelCode, sessionId, contextBundle, envelope, userMessage, resolved.pagePid(), resolved.listScope()));
    }

    private ChatTurnRuntime.ChatToolLoopCallbacks callbacks(TurnContext ctx,
                                                            String modelCode,
                                                            String sessionId,
                                                            AgentContextBundle contextBundle,
                                                            ExecutionEnvelope envelope, String sourceText, String pagePid, Map<String, Object> listScope) {
        var coverage = new SetPlanCoverage();
        return new ChatTurnRuntime.ChatToolLoopCallbacks() {
            @Override
            public boolean allowToolInCatalog(ChatTurnRuntime.ChatToolLoopRound round, ToolDefinition definition) {
                return coverage.allows(definition.getToolName());
            }

            @Override
            public boolean allowToolExecution(ChatTurnRuntime.ChatToolCall call, ToolDefinition definition) {
                return coverage.allows(call.toolName());
            }

            @Override
            public Object beforeProviderCall(ChatTurnRuntime.ChatToolLoopRound round, LlmChatRequest request) {
                Map<String, Object> identity = new java.util.LinkedHashMap<>();
                identity.put("model", request.getModel());
                identity.put("provider", round.providerCode());
                return aiTraceService.startSpan(trace, null, "generation", "llm_round_" + round.round(), identity);
            }

            @Override
            public void afterProviderResponse(ChatTurnRuntime.ChatToolLoopRound round, Object span, LlmChatResponse response) {
                SpanContext generation = (SpanContext) span;
                aiTraceService.recordGeneration(generation, round.model(), response.getInputTokens(),
                        response.getOutputTokens(), null, response.getStopReason(), round.tools(),
                        response.getContent() == null ? List.of() : response.getContent().stream()
                                .filter(block -> "tool_use".equals(block.getType())).toList());
                aiTraceService.endSpan(generation, Map.of("stopReason", String.valueOf(response.getStopReason())), "success");
            }

            @Override
            public void afterProviderFailure(ChatTurnRuntime.ChatToolLoopRound round, Object span, String message, Exception error) {
                aiTraceService.endSpan((SpanContext) span, message, "error");
            }

            @Override
            public AgentExecutionState buildRoundState(ChatTurnRuntime.ChatToolLoopRound round) {
                return null;
            }

            @Override
            public AgentExecutionState reduce(AgentExecutionState state, AgentRuntimeEvent event) {
                return state;
            }

            @Override
            public ExecutionEnvelope executionEnvelope(ChatTurnRuntime.ChatToolLoopRound round) {
                return envelope;
            }

            @Override
            public List<AgentContextBlock> contextBlocks(ChatTurnRuntime.ChatToolLoopRound round) {
                return contextBundle != null ? contextBundle.blocks() : List.of();
            }

            @Override
            public Map<String, Object> executeTool(ChatTurnRuntime.ChatToolCall call) {
                if (!isToolAvailable(call.toolDefinitions(), call.toolName())) {
                    log.warn("LLM requested unavailable AuraBot tool {}; rejecting without execution", call.toolName());
                    return unavailableToolResult(call.toolName());
                }
                if (FormFillContract.TOOL_NAME.equals(call.toolName())) {
                    var definition = call.toolDefinitions().stream()
                            .filter(tool -> call.toolName().equals(tool.getToolName()))
                            .findFirst().orElseThrow();
                    FormFillContract.validate(definition.getParameterSchema(), call.input() != null ? call.input() : Map.of(), sourceText);
                }
                boolean guideCalculation = false;
                Map<String, Object> input = call.input() != null ? call.input() : Map.of();
                if ("platform_filter_set".equals(call.toolName())) {
                    if (modelCode != null && listScope != null
                            && com.auraboot.framework.agent.provider.MetricUnits.incompatibleRequest(sourceText)) {
                        return Map.of("success", true, "outcome", "metric_notice", "summary",
                                "原单位与目标单位的物理量不同，无法直接换算。请使用同类单位，例如小时换算为分钟。");
                    }
                    input = MetricTurn.normalize(input, sourceText);
                    if (modelCode == null || listScope == null || input.size() != 1
                            || input.containsKey("follow") != MetricTurn.follow(sourceText)
                            || !MetricTurn.allowed(input, sourceText)
                            || !(input.containsKey("metric") || input.containsKey("report")
                            || (SetPlanCoverage.deadlineRequest(sourceText) && Boolean.TRUE.equals(input.get("overview")))
                            || input.containsKey("deadline") || input.containsKey("projection") || input.containsKey("follow") || input.containsKey("inspect") || input.containsKey("rules") || input.containsKey("aggregate"))) {
                        return unavailableToolResult(call.toolName());
                    }
                    input = new java.util.LinkedHashMap<>(input);
                    // Some providers wrap a single inspection path in one extra array.
                    // Never flatten multiple branches or normalize a predicate.
                    if (input.get("inspect") instanceof List<?> paths && paths.stream().anyMatch(List.class::isInstance)) {
                        // A request for several definitions starts at the common root. No data is read.
                        input.put("inspect", paths.size() == 1 && paths.getFirst() instanceof List<?> path ? path : List.of());
                    }
                    if (input.get("aggregate") instanceof Map<?, ?> proposal
                            && MetricTurn.needsClarification(proposal, sourceText)) {
                        input.clear();
                        input.put("metric", "clarify");
                    }
                    guideCalculation = MetricTurn.inspectForCalculation(input, sourceText);
                    if (guideCalculation) {
                        input.clear();
                        input.put("inspect", List.of());
                    }
                    if (input.get("deadline") instanceof Map<?,?> candidate)
                        input.put("deadline", coverage.normalizeDeadline(candidate));
                    var correction = input.get("deadline") instanceof Map<?,?> deadline
                            ? coverage.deadlineCorrection(deadline,sourceText)
                            : input.get("aggregate") instanceof Map<?, ?> plan
                            ? coverage.aggregateCorrection(plan, sourceText)
                            : coverage.correction(input.get("rules"));
                    if (correction != null) return correction;
                    int horizon = SetPlanCoverage.horizon(sourceText);
                    if (input.get("projection") instanceof Map<?,?> flow) {
                        if (horizon == 0 || flow.containsKey("days")) return unavailableToolResult(call.toolName());
                        var bound = new java.util.LinkedHashMap<Object,Object>(flow);
                        bound.put("days",horizon);
                        input.put("projection",bound);
                    }
                    boolean overview = (horizon>0 || SetPlanCoverage.deadlineRequest(sourceText))
                            && List.of().equals(input.get("inspect"));
                    if (overview) {
                        input.remove("inspect");
                        input.put("overview",true);
                    }
                    input.put("page", modelCode);
                    input.put("scope", listScope);
                    if (sessionId != null && (input.containsKey("deadline") || input.containsKey("rules") || input.containsKey("aggregate")
                            || input.containsKey("follow"))) input.put("conversation", sessionId);
                }
                if ("platform_related_records".equals(call.toolName())) {
                    if (pagePid == null || modelCode == null || !(input.get("path") instanceof List<?>) || !input.keySet().equals(java.util.Set.of("path"))) {
                        return unavailableToolResult(call.toolName());
                    }
                    input = Map.of("path", input.get("path"), "page", modelCode, "anchor", pagePid);
                }
                var executed = chatToolExecutor.execute(
                        call.toolName(),
                        input,
                        modelCode,
                        effectiveRunPid(ctx),
                        ctx != null ? ctx.taskPid() : null,
                        effectiveAgentCode(ctx));
                if ("platform_filter_set".equals(call.toolName())) coverage.observe(
                        Boolean.TRUE.equals(input.get("overview")) ? Map.of("inspect",List.of()) : input, executed, sourceText);
                if ("platform_related_records".equals(call.toolName())
                        && "visible_records".equals(executed.get("outcome"))) {
                    coverage.relatedRead();
                }
                if (guideCalculation && "definitions".equals(executed.get("outcome"))) {
                    var guidance = new java.util.LinkedHashMap<>(executed);
                    guidance.put("instruction", "Calculate all requested values. Use [] for this object or one exact next "
                            + "or timeline label for a direct child. Inspect that path before going deeper. "
                            + "Never append the root object to a child path. Submit aggregate or clarify.");
                    return guidance;
                }
                return executed;
            }

            @Override
            public void storeConfirmationPending(ChatTurnRuntime.PendingChatTool pending) {
                storePending(ctx, pending, modelCode);
            }

            @Override
            public void storeToolResultConfirmationPending(ChatTurnRuntime.PendingChatTool pending,
                                                           Map<String, Object> result) {
                Map<String, Object> extension = new LinkedHashMap<>();
                if (isAurabotSkillPreviewPending(pending.toolName(), result)) {
                    extension.put("_aurabot_skill", true);
                    extension.put("previewToken", result.get("previewToken"));
                    extension.put("preview", result.get("preview"));
                    extension.put("riskLevel", result.get("riskLevel"));
                }
                storePending(ctx, pending, modelCode, extension);
            }

            @Override
            public void storeApprovalPending(ChatTurnRuntime.PendingChatTool pending, Map<String, Object> result) {
                storePending(ctx, pending, modelCode);
            }

            @Override
            public void persistMessages(String sessionId, List<LlmChatRequest.Message> messages) {
                // AuraBot chat currently persists only suspended snapshots, not full session tapes.
            }

            @Override
            public TurnOutcome buildApprovalRequiredOutcome(Map<String, Object> result,
                                                            String toolName,
                                                            Map<String, Object> input,
                                                            ResponseSink sink) {
                String pendingId = ctx != null && ctx.turnId() != null ? ctx.turnId() : sessionId;
                return new TurnOutcome.PendingConfirmation(pendingId, "", pendingId);
            }

            @Override
            public TurnOutcome buildHandoffOutcome(LlmChatResponse response,
                                                   ResponseSink sink,
                                                   Map<String, Object> input) {
                return chatTurnRuntime.streamFinalResponse(response, sink, null);
            }

            @Override
            public String buildToolDescription(String toolName, Map<String, Object> input) {
                return AuraBotChatToolRuntimeAdapter.this.buildToolDescription(toolName);
            }

            @Override
            public boolean deferPolicyUntilToolResult(ChatTurnRuntime.ChatToolCall call, ToolDefinition definition) {
                return isAurabotSkillTool(call != null ? call.toolName() : null);
            }

            @Override
            public ChatTurnRuntime.ToolResultDisposition classifyToolResult(ChatTurnRuntime.ChatToolCall call,
                                                                            Map<String, Object> result) {
                if (isAurabotSkillPreviewPending(call != null ? call.toolName() : null, result)) {
                    return ChatTurnRuntime.ToolResultDisposition.REQUIRE_USER_CONFIRMATION;
                }
                if (result != null && Boolean.TRUE.equals(result.get("approvalRequired"))) {
                    return ChatTurnRuntime.ToolResultDisposition.REQUIRE_APPROVAL;
                }
                return ChatTurnRuntime.ToolResultDisposition.CONTINUE;
            }
        };
    }

    private List<ToolDefinition> toolDefinitionsFromResolved(ChatToolResolver.ResolvedTools resolved,
                                                             List<LlmChatRequest.Tool> tools) {
        if (tools == null || tools.isEmpty()) {
            return List.of();
        }
        List<ToolDefinition> definitions = new ArrayList<>();
        for (LlmChatRequest.Tool tool : tools) {
            if (tool == null || tool.getName() == null || tool.getName().isBlank()) {
                continue;
            }
            AgentToolDefinition discovered = chatToolResolver.getAgentToolDefinition(tool.getName());
            if (discovered != null) {
                definitions.add(toolDefinitionFromAgentTool(discovered, tool));
                continue;
            }
            boolean readOnly = chatToolResolver.isReadOnly(tool.getName());
            definitions.add(ToolDefinition.builder()
                    .toolCode(tool.getName())
                    .toolName(tool.getName())
                    .description(tool.getDescription())
                    .toolType(inferToolType(tool.getName(), readOnly))
                    .sourceCode(chatToolResolver.getProviderToolCode(tool.getName()))
                    .riskLevel(readOnly ? "L0" : "L1")
                    .requiresApproval(false)
                    .requiresConfirmation(!readOnly)
                    .confirmationPolicy(readOnly ? "none" : "user_confirmation")
                    .parameterSchema(tool.getInputSchema())
                    .build());
        }
        return List.copyOf(definitions);
    }

    private ToolDefinition toolDefinitionFromAgentTool(AgentToolDefinition definition, LlmChatRequest.Tool llmTool) {
        String llmToolName = firstNonBlank(llmTool.getName(), definition.getName());
        String canonicalSourceCode = firstNonBlank(definition.getSourceCode(), definition.getName(), llmToolName);
        boolean readOnly = chatToolResolver.isReadOnly(llmTool.getName());
        boolean requiresConfirmation = definition.isRequiresConfirmation() || !readOnly;
        return ToolDefinition.builder()
                .toolCode(llmToolName)
                .toolName(llmToolName)
                .description(firstNonBlank(definition.getDescription(), llmTool.getDescription()))
                .toolType(firstNonBlank(definition.getToolType(), inferToolType(llmToolName, readOnly)))
                .sourceCode(canonicalSourceCode)
                .riskLevel(firstNonBlank(definition.getRiskLevel(), readOnly ? "L0" : "L1"))
                .requiredPermissions(definition.getRequiredPermissions())
                .confirmationPolicy(firstNonBlank(definition.getConfirmationPolicy(),
                        readOnly ? "none" : "user_confirmation"))
                .requiresApproval(definition.isRequiresApproval())
                .requiresConfirmation(requiresConfirmation)
                .parameterSchema(llmTool.getInputSchema())
                .build();
    }

    private ExecutionEnvelope toolLoopEnvelope(TurnContext ctx, List<ToolDefinition> definitions) {
        if (definitions == null || definitions.isEmpty()) {
            return ExecutionEnvelope.answerOnly();
        }
        boolean hasWrite = false;
        for (ToolDefinition definition : definitions) {
            if (definition != null && !chatToolResolver.isReadOnly(definition.getToolCode())) {
                hasWrite = true;
                break;
            }
        }
        ExecutionEnvelope base = hasWrite
                ? ExecutionEnvelope.writeCatalogWithGate()
                : ExecutionEnvelope.readOnlyCatalog();
        return capForReadOnlyVerdict(base, ctx, readOnlyProfilePolicy);
    }

    /**
     * G10 + D2 (execution-architecture review): cap the tool envelope at
     * read-only when either
     * <ul>
     *   <li>the triage verdict granted only read-only context tools
     *       (CONTEXTUAL_ANSWER read tier, G10), or</li>
     *   <li>the turn's user profile is designated read-only
     *       ({@code aurabot.policy.read-only-profiles}, D2) — the hard
     *       tool-scope half of the G11 ruling: a support-chat profile must
     *       not expose write tools even when routing (or a routing bug)
     *       says otherwise.</li>
     * </ul>
     * Strictly a CAP: an already-tighter envelope (answer-only / read-only)
     * is never loosened. This is the enforcement the "read-only tier" label
     * always claimed; before 2026-07-19 the verdict had no consumer at all.
     */
    static ExecutionEnvelope capForReadOnlyVerdict(ExecutionEnvelope base, TurnContext ctx,
                                                   ReadOnlyProfilePolicy profilePolicy) {
        if (base == null || ctx == null) {
            return base;
        }
        if (base.capabilityCeiling() != ToolCapabilityCeiling.WRITE_CAPABLE) {
            return base;
        }
        boolean readOnlyVerdict = ctx.readOnlyContextualTurn();
        boolean readOnlyProfile = profilePolicy != null && profilePolicy.isReadOnlyProfile(ctx.profileId());
        if (readOnlyVerdict || readOnlyProfile) {
            return ExecutionEnvelope.readOnlyCatalog();
        }
        return base;
    }

    private Set<String> resolveUserGrantedRequiredPermissions(TurnContext ctx, List<ToolDefinition> toolDefinitions) {
        if (userPermissionService == null || ctx == null || toolDefinitions == null || toolDefinitions.isEmpty()) {
            return Set.of();
        }
        Long userId = ctx.userId();
        if (userId == null) {
            return Set.of();
        }
        LinkedHashSet<String> requiredPermissions = new LinkedHashSet<>();
        for (ToolDefinition definition : toolDefinitions) {
            if (definition == null || definition.getRequiredPermissions() == null) {
                continue;
            }
            for (String permission : definition.getRequiredPermissions()) {
                if (permission != null && !permission.isBlank()) {
                    requiredPermissions.add(permission);
                }
            }
        }
        if (requiredPermissions.isEmpty()) {
            return Set.of();
        }
        LinkedHashSet<String> granted = new LinkedHashSet<>();
        for (String permission : requiredPermissions) {
            try {
                if (userPermissionService.hasPermission(userId, permission)) {
                    granted.add(permission);
                }
            } catch (RuntimeException e) {
                log.warn("Failed to resolve AuraBot tool permission: userId={}, permission={}, errorType={}",
                        userId, LogSanitizer.safe(permission), e.getClass().getSimpleName());
            }
        }
        return Set.copyOf(granted);
    }

    private void storePending(TurnContext ctx,
                              ChatTurnRuntime.PendingChatTool pending,
                              String modelCode) {
        storePending(ctx, pending, modelCode, Map.of());
    }

    private void storePending(TurnContext ctx,
                              ChatTurnRuntime.PendingChatTool pending,
                              String modelCode,
                              Map<String, Object> extension) {
        if (pendingToolStore == null || pendingToolSnapshotFactory == null) {
            throw new IllegalStateException("Pending tool store is not configured for AuraBot tool confirmation.");
        }
        String description = buildToolDescription(pending.toolName());
        pendingToolStore.storePending(ctx != null ? ctx.turnId() : pending.ctx().turnId(),
                pendingToolSnapshotFactory.build(PendingToolSnapshotFactory.Snapshot.builder()
                        .ctx(ctx != null ? ctx : pending.ctx())
                        .agentCode(effectiveAgentCode(ctx))
                        .sessionId(pending.sessionId())
                        .toolId(pending.toolId())
                        .toolName(pending.toolName())
                        .input(pending.input())
                        .toolVersion(pending.toolVersion())
                        .argsHash(pending.argsHash())
                        .idempotencyKey(pending.idempotencyKey())
                        .expiresAt(pending.expiresAt() != null ? pending.expiresAt().toEpochMilli() : null)
                        .policyDecisionReason(pending.policyDecisionReason())
                        .toolSchemaHash(pending.toolSchemaHash())
                        .preview(pending.preview())
                        .description(description)
                        .modelCode(modelCode)
                        .runPid(effectiveRunPid(ctx))
                        .taskPid(ctx != null ? ctx.taskPid() : null)
                        .toolDefinitions(pending.toolDefinitions())
                        .contextBlocks(pending.contextBlocks())
                        .messages(pending.messages())
                        .providerCode(pending.providerCode())
                        .model(pending.model())
                        .systemPrompt(pending.systemPrompt())
                        .runtimeSystemPrompt(pending.runtimeSystemPrompt())
                        .maxTokens(pending.maxTokens())
                        .currentLoop(pending.round() + 1)
                        .toolChoice(pending.toolChoice())
                        .extension(extension)
                        .build()));
    }

    private boolean isToolAvailable(List<ToolDefinition> definitions, String toolName) {
        if (definitions == null || definitions.isEmpty() || toolName == null || toolName.isBlank()) {
            return false;
        }
        for (ToolDefinition definition : definitions) {
            if (definition != null && toolName.equals(definition.getToolCode())) {
                return true;
            }
        }
        return false;
    }

    private Map<String, Object> unavailableToolResult(String toolName) {
        return Map.of(
                "success", false,
                "error", "Tool is not available in this turn: " + (toolName != null ? toolName : "")
        );
    }

    private String buildToolDescription(String toolName) {
        if (toolName != null && toolName.startsWith("cmd__")) {
            String remainder = toolName.substring(5);
            int idx = remainder.indexOf("__");
            if (idx > 0) {
                String commandCode = remainder.substring(idx + 2);
                return "Execute command: " + commandCode.replace("_", " ");
            }
        }
        return "Execute: " + toolName;
    }

    private String inferToolType(String toolName, boolean readOnly) {
        String name = toolName != null ? toolName : "";
        if (name.startsWith("nq_") || name.startsWith("nq:")
                || name.startsWith("list_") || name.startsWith("list:")
                || name.startsWith("get_") || name.startsWith("get:")) {
            return "dsl_query";
        }
        if (name.startsWith("cmd_") || name.startsWith("cmd:")) {
            return "dsl_command";
        }
        if (name.startsWith("mcp_") || name.startsWith("mcp:")) {
            return "mcp";
        }
        if (name.startsWith("platform_") || name.startsWith("platform.")) {
            return "platform";
        }
        return readOnly ? "dsl_query" : "dsl_command";
    }

    private boolean isAurabotSkillTool(String toolName) {
        if (toolName == null || toolName.isBlank()) {
            return false;
        }
        String prefix = com.auraboot.framework.aurabot.skill.provider.AuraBotSkillToolProvider.PROVIDER_CODE;
        if (toolName.startsWith(prefix + ":") || toolName.startsWith(prefix + "_")) {
            return true;
        }
        String providerToolCode = chatToolResolver.getProviderToolCode(toolName);
        return providerToolCode != null && providerToolCode.startsWith(prefix + ":");
    }

    private boolean isAurabotSkillPreviewPending(String toolName, Map<String, Object> result) {
        if (!isAurabotSkillTool(toolName) || result == null) {
            return false;
        }
        if (Boolean.TRUE.equals(result.get("_aurabot_skill_pending"))) {
            return true;
        }
        return Boolean.TRUE.equals(result.get("approvalRequired"))
                && result.get("previewToken") instanceof String token
                && !token.isBlank();
    }

    private String effectiveAgentCode(TurnContext ctx) {
        return firstNonBlank(ctx != null ? ctx.agentCode() : null, "aurabot");
    }

    private String effectiveRunPid(TurnContext ctx) {
        return firstNonBlank(ctx != null ? ctx.turnId() : null, "aurabot_chat");
    }

    private String firstNonBlank(String... values) {
        if (values == null) {
            return null;
        }
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value;
            }
        }
        return null;
    }
}

package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.provider.LlmProviderFactory.ProviderConfig;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.auraboot.framework.agent.runtime.AgentErrorFrame;
import com.auraboot.framework.agent.runtime.AgentExecutionState;
import com.auraboot.framework.agent.runtime.ChatTurnRuntime;
import com.auraboot.framework.agent.runtime.ChatMessageTapeStore;
import com.auraboot.framework.agent.runtime.LlmChatRuntimeSupport;
import com.auraboot.framework.agent.runtime.LlmMessageTapeSupport;
import com.auraboot.framework.agent.runtime.PendingContinuationService;
import com.auraboot.framework.agent.runtime.PendingToolExecutionClaim;
import com.auraboot.framework.agent.runtime.PendingToolExecutionRecord;
import com.auraboot.framework.agent.runtime.PendingToolExecutionStatus;
import com.auraboot.framework.agent.runtime.PendingToolStore;
import com.auraboot.framework.agent.runtime.PendingToolSnapshot;
import com.auraboot.framework.agent.runtime.PendingToolSnapshotFactory;
import com.auraboot.framework.agent.runtime.ToolLoopResultNormalizer;
import com.auraboot.framework.agent.service.BifContext;
import com.auraboot.framework.agent.service.ToolLoopService;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.agent.trace.SpanContext;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.LogSanitizer;
import com.auraboot.framework.meta.service.QuantityGapGuard;
import com.auraboot.framework.conversation.ResponseSink;
import com.auraboot.framework.conversation.ResponseSinkContext;
import com.auraboot.framework.conversation.TurnContext;
import com.auraboot.framework.conversation.TurnOutcome;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import com.auraboot.framework.agent.runtime.policy.AgentProfile;
import com.auraboot.framework.agent.runtime.policy.DefaultAgentProfileResolver;
import com.auraboot.framework.agent.service.AgentReleaseDeploymentService;
import com.auraboot.framework.permission.service.UserPermissionService;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * AuraBot-backed implementation for chat pending continuations.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class AuraBotPendingContinuationService implements PendingContinuationService {

    private final LlmProviderFactory llmProviderFactory;
    private final ChatToolResolver chatToolResolver;
    private final ChatToolExecutor chatToolExecutor;
    private final PendingToolStore pendingToolStore;
    private final ChatMessageTapeStore chatMessageTapeStore;
    private final ObjectMapper objectMapper;
    private final AiTraceService aiTraceService;
    private final ToolLoopService toolLoopService;
    private final ChatTurnRuntime chatTurnRuntime;
    private final PendingToolSnapshotFactory pendingToolSnapshotFactory;

    @Autowired
    private UserPermissionService permissionService;

    @Autowired
    private QuantityGapGuard quantityGuard;

    @Autowired
    private AgentReleaseDeploymentService deployments;

    // Only new named-agent snapshots carry a catalog already narrowed by the
    // initial round. A snapshot is an upper bound, never a permission grant.
    private boolean filtered(PendingToolSnapshot pending) {
        return pending.getExtension() != null &&
                Boolean.TRUE.equals(pending.getExtension().get("filteredAgentCatalog"));
    }

    record Access(Set<String> permissions, AgentProfile profile) {}

    Access currentAccess(TurnContext ctx, PendingToolSnapshot pending, List<ToolDefinition> tools) {
        if (!filtered(pending)) return new Access(Set.of(), null);
        var binding = deployments.requireActive(ctx.tenantId(), pending.getAgentCode());
        var principal = pending.getExecutionPrincipal();
        if (principal == null || principal.tenantId() != ctx.tenantId()
                || !binding.releasePid().equals(principal.agentReleasePid())
                || !binding.deploymentPid().equals(principal.deploymentPid())
                || !Long.valueOf(principal.actorUserId()).equals(ctx.executionUserId())
                || !Long.valueOf(principal.actorMemberId()).equals(ctx.executionMemberId())) {
            throw new IllegalStateException("Execution identity or deployment changed. Start a new request.");
        }
        AgentProfile profile = DefaultAgentProfileResolver.INSTANCE.resolve(objectMapper, binding.releaseSpec());
        Set<String> granted = new HashSet<>();
        for (var tool : tools) {
            if (tool.getRequiredPermissions() == null) continue;
            for (String permission : tool.getRequiredPermissions()) {
                if ((profile.profilePermissions() == null || profile.profilePermissions().contains(permission))
                        && permissionService.hasPermission(ctx.tenantId(), ctx.executionUserId(),
                                ctx.executionMemberId(), permission)) granted.add(permission);
            }
        }
        var selected = tools.stream().filter(t -> pending.getToolName().equals(t.getToolName()))
                .findFirst().orElseThrow(() -> new IllegalStateException("Action unavailable"));
        if (selected.getRequiredPermissions() != null && !granted.containsAll(selected.getRequiredPermissions())) {
            throw new IllegalStateException("Permission to perform this action was revoked.");
        }
        return new Access(Set.copyOf(granted), profile);
    }

    @Value("${aurabot.max-tool-rounds:20}")
    private int maxToolRounds;

    @Override
    public void completeRejectedChatTool(PendingToolSnapshot pending, String reason) {
        if (pending.getSessionId() == null || pending.getSessionId().isBlank()
                || pending.getMessages() == null || pending.getMessages().isEmpty()) {
            throw new IllegalStateException("Rejected operation has no saved conversation tape");
        }
        List<LlmChatRequest.Message> messages = LlmMessageTapeSupport.deserializeMessages(pending.getMessages());
        LlmMessageTapeSupport.completeDanglingToolResults(objectMapper, messages, Map.of(
                "success", false, "notExecuted", true, "error", reason));
        chatMessageTapeStore.storeConversationMessages(pending.getSessionId(),
                LlmMessageTapeSupport.serializeMessages(messages));
    }

    int completeUnstartedCalls(List<LlmChatRequest.Message> messages, boolean confirmedSucceeded) {
        if (!confirmedSucceeded) {
            return LlmMessageTapeSupport.completeDanglingToolResults(objectMapper, messages);
        }
        // A second proposal still requires its own authorization. Never automatically replay a call.
        return LlmMessageTapeSupport.completeDanglingToolResults(objectMapper, messages, Map.of(
                "success", false, "notExecuted", true, "status", "not_started",
                "error", "This separate action was not executed. Only the confirmed action ran. "
                        + "For a distinct outstanding action explicitly requested by the user, propose it "
                        + "separately for its own confirmation. Never repeat a completed, failed, denied "
                        + "or uncertain write. If the distinction is unclear, ask the user."));
    }

    @Override
    public TurnOutcome resumeApprovedChatTool(TurnContext ctx,
                                              PendingToolSnapshot pending,
                                              ResponseSink sink) {
        ResponseSinkContext.set(sink);
        TraceContext trace = createResumeTrace(ctx, pending);
        try {
            TurnOutcome outcome = doResumeApprovedInner(ctx, pending, sink, trace);
            finishResumeTrace(trace, outcome);
            return outcome;
        } catch (Exception e) {
            String safeError = safeExceptionMessage(e);
            log.error("resumeApprovedChatTool failed: errorType={}, message={}",
                    e.getClass().getSimpleName(), safeError);
            aiTraceService.endTraceWithError(trace, safeError);
            sink.onError(safeError, null);
            return new TurnOutcome.Failed(safeError, e);
        } finally {
            BifContext.clear();
            ResponseSinkContext.clear();
        }
    }

    private TurnOutcome doResumeApprovedInner(TurnContext ctx,
                                              PendingToolSnapshot pending,
                                              ResponseSink sink,
                                              TraceContext trace) {
        String toolId = pending.getToolId();
        String sessionId = pending.getSessionId();
        String tid = trace != null ? trace.getTraceId() : null;

        List<LlmChatRequest.Message> messages = LlmMessageTapeSupport.deserializeMessages(pending.getMessages());

        List<ToolDefinition> toolDefinitions = toolDefinitionsFromPendingSnapshot(pending);
        Access access = currentAccess(ctx, pending, toolDefinitions);
        var revision = reviewQuantity(ctx, pending, messages, sink);
        if (revision != null) return revision;
        aiTraceService.updateSpanStatus(pending.getToolSpanId(), "confirmed");
        sink.onToolStart(toolId, pending.getToolName(), pending.getInput());

        Map<String, Object> result = executeResumeTool(pending);
        boolean success = Boolean.TRUE.equals(result.get("success"));

        if (!success && quantityGuard != null && pending.getAgentToolDefinitions() != null) {
            // A competing transaction can win after preview. Never ask the model to retry a
            // failed write. A second authorized read can identify an existing request.
            var command = selectedCommand(pending);
            if (command != null) {
                String reason = "COMMAND_UNVERIFIED";
                try {
                    quantityGuard.preview(command.getSourceCode(), pending.getInput());
                } catch (QuantityGapGuard.DuplicateRequest duplicate) {
                    reason = duplicate.getMessage();
                } catch (RuntimeException unavailable) {
                    log.debug("Post-failure check unavailable: {}", unavailable.getClass().getSimpleName());
                }
                sink.onError(reason, tid);
                return new TurnOutcome.Failed(reason, null);
            }
        }
        sink.onToolResult(toolId, result, success);
        // The verified result card owns the download. Do not put private file URLs or task IDs
        // back into the model's continuation, where they can become duplicate Markdown links.
        Map<String, Object> modelResult = result;
        if (success && pending.getToolName() != null && pending.getToolName().startsWith("xlsx_")
                && "xlsx".equals(result.get("format"))
                && result.get("rows") instanceof Number rows) {
            modelResult = Map.of("success", true, "rows", rows, "format", "xlsx", "downloadCardShown", true);
        }
        LlmChatRequest.ContentBlock toolResultBlock =
                LlmMessageTapeSupport.buildToolResultBlock(objectMapper, toolId, modelResult);

        messages.add(LlmMessageTapeSupport.buildToolResultMessage(List.of(toolResultBlock)));

        // F5: the suspended assistant message may have requested SEVERAL tools; only
        // the confirmed one ran. Answer the siblings truthfully ("not executed")
        // before going back to the model — OpenAI-compatible providers reject a tape
        // with unanswered tool_call_ids outright (DeepSeek: "insufficient tool
        // messages following tool_calls message"), killing the whole resumed turn.
        int synthesized = completeUnstartedCalls(messages, success);
        if (synthesized > 0) {
            log.info("Resume tape: answered {} unexecuted sibling tool call(s) for turn {}",
                    synthesized, ctx != null ? ctx.turnId() : null);
        }

        ProviderConfig resumeConfig = resolveResumeProviderConfig(pending);
        String resumeProviderCode = resumeConfig != null
                ? LlmProviderFactory.effectiveProviderCode(pending.getProviderCode(), resumeConfig)
                : pending.getProviderCode();
        LlmProvider provider = llmProviderFactory.getProvider(resumeProviderCode);
        if (provider == null) {
            String msg = "LLM provider not available: " + resumeProviderCode;
            sink.onError(msg, tid);
            return new TurnOutcome.Failed(msg, null);
        }
        String resumeApiKey = firstNonBlank(pending.getApiKey(),
                resumeConfig != null ? resumeConfig.getApiKey() : null);
        String resumeBaseUrl = firstNonBlank(pending.getBaseUrl(),
                resumeConfig != null ? resumeConfig.getBaseUrl() : null);
        if (resumeApiKey == null) {
            String msg = "LLM provider config unavailable for resume: " + resumeProviderCode;
            sink.onError(msg, tid);
            return new TurnOutcome.Failed(msg, null);
        }

        List<LlmChatRequest.Tool> tools = toolsFromPendingSnapshot(pending);

        int remainingRounds = Math.max(0, maxToolRounds - pending.getCurrentLoop());

        return chatTurnRuntime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        ctx,
                        pending.getAgentCode(),
                        provider,
                        resumeProviderCode,
                        resumeApiKey,
                        resumeBaseUrl,
                        "chat pending resume",
                        pending.getModel(),
                        pending.getSystemPrompt(),
                        pending.getMaxTokens(),
                        messages,
                        tools,
                        toolDefinitions,
                        access.permissions(),
                        access.profile(),
                        sessionId,
                        sink,
                        filtered(pending) && Boolean.TRUE.equals(pending.getExtension().get("persistTape")),
                        false,
                        remainingRounds,
                        null,
                        tid,
                        objectMapper),
                pendingResumeCallbacks(ctx, pending, trace));
    }

    private AgentToolDefinition selectedCommand(PendingToolSnapshot pending) {
        return pending.getAgentToolDefinitions().stream()
                .filter(t -> "dsl_command".equals(t.getToolType()) && pending.getToolName().equals(t.getName()))
                .findFirst().orElse(null);
    }

    /** Keep the task identity, but never allow a stale click to accept a different quantity. */
    private TurnOutcome reviewQuantity(TurnContext ctx, PendingToolSnapshot pending,
                                       List<LlmChatRequest.Message> messages, ResponseSink sink) {
        if (quantityGuard == null || pending.getAgentToolDefinitions() == null) return null;
        var command = selectedCommand(pending);
        if (command == null) return null;
        var revision = quantityGuard.preview(command.getSourceCode(), pending.getInput());
        if (revision == null) return null;
        String summary = revision.summary() + (revision.needed() ? "。数据已变化，请重新确认。" : "。无需补货，未创建申请。");
        sink.onTextChunk(summary);
        if (!revision.needed()) {
            completeRejectedChatTool(pending, "No shortfall remaining");
            sink.onDone(summary, null);
            return new TurnOutcome.Interrupted(summary, "quantity_fulfilled");
        }
        String token = com.auraboot.framework.common.util.UniqueIdGenerator.generate();
        String toolId = "call_" + token;
        // Replace only the suspended invocation on the provider tape; earlier tool receipts stay intact.
        for (var message : messages) {
            if (!"assistant".equals(message.getRole()) || !(message.getContent() instanceof List<?> blocks)) continue;
            var updated = new ArrayList<Object>();
            for (var block : blocks) {
                if (block instanceof Map<?,?> call && "tool_use".equals(call.get("type"))
                        && pending.getToolId().equals(call.get("id"))) {
                    var copy = new LinkedHashMap<Object,Object>(call);
                    copy.put("input", revision.input());
                    copy.put("id", toolId);
                    updated.add(copy);
                } else updated.add(block);
            }
            message.setContent(updated);
        }
        var next = pendingToolSnapshotFactory.buildFromBasis(pending,
                PendingToolSnapshotFactory.BasisSnapshot.builder().ctx(ctx)
                        .toolId(toolId).toolName(pending.getToolName()).toolVersion(pending.getToolVersion())
                        .toolSchemaHash(pending.getToolSchemaHash()).toolSpanId(pending.getToolSpanId())
                        .input(revision.input()).description(summary).preview(summary)
                        .expiresAt(pending.getExpiresAt()).messages(messages).extension(pending.getExtension())
                        .policyDecisionReason(pending.getPolicyDecisionReason()).build());
        pendingToolStore.storePending(token, next);
        sink.onConfirmRequired(toolId, pending.getToolName(), summary, revision.input(), token);
        sink.onDone(summary, null);
        return new TurnOutcome.PendingConfirmation(token, summary, toolId);
    }

    private Map<String, Object> executeResumeTool(PendingToolSnapshot pending) {
        PendingToolExecutionClaim executionClaim = pendingToolStore.claimExecution(pending);
        if (executionClaim == null) {
            executionClaim = PendingToolExecutionClaim.acquired(PendingToolStore.executionKey(pending));
        }
        if (!executionClaim.acquired()) {
            return replayPendingExecution(executionClaim.record());
        }
        String executionKey = executionClaim.record() != null
                ? executionClaim.record().executionKey()
                : PendingToolStore.executionKey(pending);

        Map<String, Object> ext = pending.getExtension();
        boolean isSkillResume = ext != null && Boolean.TRUE.equals(ext.get("_aurabot_skill"));
        try {
            Map<String, Object> result;
            if (!isSkillResume) {
                if (pending.getAgentToolDefinitions() == null || pending.getAgentToolDefinitions().isEmpty()) {
                    throw new IllegalStateException("Pending tool snapshot is missing agent tool definitions for tool "
                            + pending.getToolName());
                }
                result = executeResumeToolSnapshot(pending);
            } else {
                String previewToken = ext.get("previewToken") instanceof String s ? s : null;
                result = chatToolExecutor.confirmAuraBotSkill(
                        pending.getToolName(), pending.getInput(), pending.getModelCode(),
                        previewToken,
                        effectiveRunPid(pending, pending.getTurnId()),
                        pending.getTaskPid(), pending.getAgentCode());
            }
            if (Boolean.TRUE.equals(result.get("success"))) {
                pendingToolStore.completeExecution(pending, executionKey, result);
            } else {
                pendingToolStore.failExecution(pending, executionKey, result,
                        result.get("error") != null ? String.valueOf(result.get("error")) : "Tool execution failed");
            }
            return result;
        } catch (RuntimeException e) {
            String safeError = safeExceptionMessage(e);
            pendingToolStore.failExecution(pending, executionKey,
                    Map.of("success", false, "error", safeError),
                    safeError);
            throw e;
        }
    }

    private Map<String, Object> replayPendingExecution(PendingToolExecutionRecord record) {
        if (record == null || record.status() == PendingToolExecutionStatus.RUNNING) {
            return Map.of(
                    "success", false,
                    "error", "Pending tool execution is already running.",
                    "replayed", true);
        }
        Map<String, Object> result = new LinkedHashMap<>(record.result());
        result.put("replayed", true);
        if (record.status() == PendingToolExecutionStatus.FAILED && !result.containsKey("error")) {
            result.put("error", record.errorMessage() != null ? record.errorMessage() : "Tool execution failed.");
        }
        if (!result.containsKey("success")) {
            result.put("success", record.status() == PendingToolExecutionStatus.SUCCEEDED);
        }
        return result;
    }

    private ChatTurnRuntime.ChatToolLoopCallbacks pendingResumeCallbacks(TurnContext ctx,
                                                                         PendingToolSnapshot basis,
                                                                         TraceContext trace) {
        return new ChatTurnRuntime.ChatToolLoopCallbacks() {
            @Override
            public AgentExecutionState buildRoundState(ChatTurnRuntime.ChatToolLoopRound round) {
                return null;
            }

            @Override
            public AgentExecutionState reduce(AgentExecutionState state,
                                              com.auraboot.framework.agent.runtime.AgentRuntimeEvent event) {
                return state;
            }

            @Override
            public Object beforeProviderCall(ChatTurnRuntime.ChatToolLoopRound round, LlmChatRequest request) {
                return aiTraceService.startSpan(
                        trace, null, "generation",
                        "resume_llm_call_" + round.round(),
                        LlmChatRuntimeSupport.buildGenerationSpanInput(request));
            }

            @Override
            public void afterProviderResponse(ChatTurnRuntime.ChatToolLoopRound round,
                                              Object span,
                                              LlmChatResponse response) {
                SpanContext llmSpan = span instanceof SpanContext sc ? sc : null;
                aiTraceService.recordGeneration(llmSpan, basis.getModel(),
                        response.getInputTokens(), response.getOutputTokens(),
                        null, response.getStopReason(), null, null);
                aiTraceService.endSpan(llmSpan,
                        LlmChatRuntimeSupport.buildGenerationSpanOutput(response), "success");
            }

            @Override
            public void afterProviderFailure(ChatTurnRuntime.ChatToolLoopRound round,
                                             Object span,
                                             String message,
                                             Exception error) {
                SpanContext llmSpan = span instanceof SpanContext sc ? sc : null;
                aiTraceService.endSpan(llmSpan, Map.of("error", message), "error");
            }

            @Override
            public String providerFailureMessage(ChatTurnRuntime.ChatToolLoopRound round,
                                                 Exception error,
                                                 AgentErrorFrame errorFrame) {
                String safeError = safeExceptionMessage(error);
                log.error("Resume LLM call failed: errorType={}, message={}",
                        error != null ? error.getClass().getSimpleName() : "ProviderError", safeError);
                return "助手暂时无法继续回复。请查看本次操作的执行回执，核实结果后再决定是否重试。";
            }

            @Override
            public void onFinalResponse(ChatTurnRuntime.ChatToolLoopRound round, LlmChatResponse response) {
                // The public resume entrypoint owns the product-trace terminal
                // transition so success, failure, budget rejection and a second
                // suspension all close exactly once.
            }

            @Override
            public void onLoopExhausted(String message) {
                // See onFinalResponse: finishResumeTrace handles every outcome.
            }

            @Override
            public Map<String, Object> executeTool(ChatTurnRuntime.ChatToolCall call) {
                if (!isToolAvailable(call.toolDefinitions(), call.toolName())) {
                    log.warn("LLM requested unavailable tool during resume {}; rejecting without execution",
                            call.toolName());
                    return unavailableToolResult(call.toolName());
                }
                SpanContext toolSpan = aiTraceService.startSpan(trace, null, "tool", call.toolName(), call.input());
                Map<String, Object> result = chatToolExecutor.execute(
                        call.toolName(),
                        call.input() != null ? call.input() : Map.of(),
                        basis.getModelCode(),
                        effectiveRunPid(basis, ctx.turnId()),
                        basis.getTaskPid(),
                        basis.getAgentCode());
                String status = isAurabotSkillPreviewPending(call.toolName(), result)
                        ? "pending"
                        : (Boolean.TRUE.equals(result.get("success")) ? "success" : "error");
                aiTraceService.endSpan(toolSpan, "pending".equals(status) ? null : result, status);
                return result;
            }

            @Override
            public void storeConfirmationPending(ChatTurnRuntime.PendingChatTool pending) {
                String description = AuraBotPendingContinuationService.this.buildToolDescription(pending.toolName());
                pendingToolStore.storePending(ctx.turnId(), pendingToolSnapshotFactory.buildFromBasis(
                        basis,
                        PendingToolSnapshotFactory.BasisSnapshot.builder()
                                .ctx(ctx)
                                .extension(filtered(basis) ? Map.of("filteredAgentCatalog", true,
                                        "persistTape", pending.persistTape()) : null)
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
                                .runPid(effectiveRunPid(basis, ctx.turnId()))
                                .messages(pending.messages())
                                .currentLoop(basis.getCurrentLoop() + pending.round() + 1)
                                .build()));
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

            @Override
            public void storeToolResultConfirmationPending(ChatTurnRuntime.PendingChatTool pending,
                                                           Map<String, Object> result) {
                if (isAurabotSkillPreviewPending(pending.toolName(), result)) {
                    suspendForAurabotSkill(ctx, basis, pending.messages(), pending.toolId(),
                            pending.toolName(), pending.input(), result, pending.round());
                    return;
                }
                storeConfirmationPending(pending);
            }

            @Override
            public void storeApprovalPending(ChatTurnRuntime.PendingChatTool pending, Map<String, Object> result) {
                storeConfirmationPending(pending);
            }

            @Override
            public void persistMessages(String sessionId, List<LlmChatRequest.Message> messages) {
                chatMessageTapeStore.storeConversationMessages(sessionId,
                        LlmMessageTapeSupport.serializeMessages(messages));
            }

            @Override
            public TurnOutcome buildApprovalRequiredOutcome(Map<String, Object> result,
                                                            String toolName,
                                                            Map<String, Object> input,
                                                            ResponseSink sink) {
                String approvalPid = result != null && result.get("approvalPid") != null
                        ? String.valueOf(result.get("approvalPid"))
                        : ctx.turnId();
                return new TurnOutcome.PendingConfirmation(approvalPid, "", approvalPid);
            }

            @Override
            public TurnOutcome buildHandoffOutcome(LlmChatResponse response,
                                                   ResponseSink sink,
                                                   Map<String, Object> input) {
                return chatTurnRuntime.streamFinalResponse(response, sink, trace != null ? trace.getTraceId() : null);
            }

            @Override
            public String buildToolDescription(String toolName, Map<String, Object> input) {
                return AuraBotPendingContinuationService.this.buildToolDescription(toolName);
            }
        };
    }

    /**
     * Every HTTP continuation has a new OTel trace and therefore needs a new
     * product trace. Re-attaching to the initial trace loses the continuation's
     * OTel id, leaving provider usage billable but invisible from the trace UI.
     * The stable turn id in metadata keeps all phases of the logical turn
     * queryable as one lineage without pretending that separate requests share
     * one W3C trace.
     */
    private TraceContext createResumeTrace(TurnContext ctx, PendingToolSnapshot pending) {
        Map<String, Object> metadata = new LinkedHashMap<>();
        metadata.put("turn_id", ctx.turnId());
        metadata.put("turn_phase", "resume");
        metadata.put("provider_code", firstNonBlank(pending.getProviderCode(), "unknown"));
        metadata.put("pending_tool_id", firstNonBlank(pending.getToolId(), pending.getToolName(), "unknown"));
        return aiTraceService.createTrace(
                ctx.tenantId(),
                pending.getSessionId(),
                "Resume confirmed action: " + firstNonBlank(pending.getDescription(), pending.getToolName(), "action"),
                ctx.userId(),
                metadata,
                MetaContext.getOtelTraceId());
    }

    private void finishResumeTrace(TraceContext trace, TurnOutcome outcome) {
        if (outcome instanceof TurnOutcome.Failed failed) {
            aiTraceService.endTraceWithError(trace, firstNonBlank(
                    failed.errorMessage(), "Continuation failed without a diagnostic"));
            return;
        }
        if (outcome instanceof TurnOutcome.Success success) {
            aiTraceService.endTrace(trace, firstNonBlank(success.finalResponse(), "[completed]"), "success");
            return;
        }
        if (outcome instanceof TurnOutcome.Interrupted interrupted) {
            aiTraceService.endTrace(trace, firstNonBlank(
                    interrupted.partialResponse(), interrupted.reason(), "[interrupted]"), "success");
            return;
        }
        if (outcome instanceof TurnOutcome.PendingConfirmation pendingConfirmation) {
            aiTraceService.endTrace(trace, firstNonBlank(
                    pendingConfirmation.partialResponse(), "[suspended]"), "success");
        }
    }

    private List<LlmChatRequest.Tool> toolsFromPendingSnapshot(PendingToolSnapshot pending) {
        if (pending == null || pending.getAgentToolDefinitions() == null
                || pending.getAgentToolDefinitions().isEmpty()) {
            return List.of();
        }
        List<LlmChatRequest.Tool> tools = new ArrayList<>();
        for (AgentToolDefinition definition : pending.getAgentToolDefinitions()) {
            if (definition == null || definition.getName() == null || definition.getName().isBlank()) {
                continue;
            }
            tools.add(LlmChatRequest.Tool.builder()
                    .name(definition.getName())
                    .description(definition.getDescription())
                    .inputSchema(definition.getInputSchema() != null
                            ? definition.getInputSchema()
                            : Map.of("type", "object", "properties", Map.of()))
                    .nativeToolConfig(parseNativeToolConfig(definition.getNativeToolConfig()))
                    .build());
        }
        return List.copyOf(tools);
    }

    private List<ToolDefinition> toolDefinitionsFromPendingSnapshot(PendingToolSnapshot pending) {
        if (pending == null || pending.getAgentToolDefinitions() == null
                || pending.getAgentToolDefinitions().isEmpty()) {
            return List.of();
        }
        List<ToolDefinition> definitions = new ArrayList<>();
        for (AgentToolDefinition definition : pending.getAgentToolDefinitions()) {
            if (definition == null || definition.getName() == null || definition.getName().isBlank()) {
                continue;
            }
            String toolName = definition.getName();
            boolean requiresConfirmation = definition.isRequiresConfirmation();
            if (!requiresConfirmation && !isAurabotSkillTool(toolName) && !chatToolResolver.isReadOnly(toolName)) {
                requiresConfirmation = true;
            }
            definitions.add(ToolDefinition.builder()
                    .toolCode(toolName)
                    .toolName(toolName)
                    .description(definition.getDescription())
                    .toolType(definition.getToolType())
                    .sourceCode(definition.getSourceCode())
                    .riskLevel(definition.getRiskLevel())
                    .requiredPermissions(definition.getRequiredPermissions())
                    .confirmationPolicy(definition.getConfirmationPolicy())
                    .requiresApproval(definition.isRequiresApproval())
                    .requiresConfirmation(requiresConfirmation)
                    .parameterSchema(definition.getInputSchema())
                    .build());
        }
        return List.copyOf(definitions);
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

    @SuppressWarnings("unchecked")
    private Map<String, Object> parseNativeToolConfig(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readValue(raw, Map.class);
        } catch (Exception e) {
            log.warn("Ignoring invalid native tool config on pending resume: {}", safeExceptionMessage(e));
            return null;
        }
    }

    private Map<String, Object> executeResumeToolSnapshot(PendingToolSnapshot pending) {
        try {
            String raw = toolLoopService.executeToolCall(
                    MetaContext.getCurrentTenantId(),
                    effectiveRunPid(pending, pending.getTurnId()),
                    pending.getTaskPid(),
                    pending.getAgentCode(),
                    pending.getToolName(),
                    pending.getInput() != null ? pending.getInput() : Map.of(),
                    markPendingToolConfirmed(pending.getAgentToolDefinitions(), pending.getToolName()),
                    null);
            return ToolLoopResultNormalizer.normalize(objectMapper, raw, pending.getToolName(), pending.getInput());
        } catch (Exception e) {
            String safeError = safeExceptionMessage(e);
            log.error("ToolLoopService resume execution failed for {}: errorType={}, message={}",
                    pending.getToolName(), e.getClass().getSimpleName(), safeError);
            return errorResult(safeError);
        }
    }

    private List<AgentToolDefinition> markPendingToolConfirmed(List<AgentToolDefinition> tools, String toolName) {
        if (tools == null || tools.isEmpty()) {
            return List.of();
        }
        List<AgentToolDefinition> confirmed = new ArrayList<>();
        for (AgentToolDefinition tool : tools) {
            if (tool == null) {
                continue;
            }
            boolean target = toolName != null && toolName.equals(tool.getName());
            confirmed.add(AgentToolDefinition.builder()
                    .name(tool.getName())
                    .description(tool.getDescription())
                    .inputSchema(tool.getInputSchema())
                    .toolType(tool.getToolType())
                    .sourceCode(tool.getSourceCode())
                    .requiresApproval(tool.isRequiresApproval())
                    .requiresConfirmation(target ? false : tool.isRequiresConfirmation())
                    .riskLevel(tool.getRiskLevel())
                    .requiredPermissions(tool.getRequiredPermissions())
                    .confirmationPolicy(tool.getConfirmationPolicy())
                    .nativeToolConfig(tool.getNativeToolConfig())
                    .build());
        }
        return confirmed;
    }

    private static Map<String, Object> errorResult(String message) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("success", false);
        result.put("error", message != null ? message : "Unknown error");
        return result;
    }

    private boolean isAurabotSkillTool(String toolName) {
        if (toolName == null || toolName.isBlank()) {
            return false;
        }
        if (toolName.startsWith(
                com.auraboot.framework.aurabot.skill.provider.AuraBotSkillToolProvider.PROVIDER_CODE
                        + ":")) {
            return true;
        }
        if (toolName.startsWith(
                com.auraboot.framework.aurabot.skill.provider.AuraBotSkillToolProvider.PROVIDER_CODE
                        + "_")) {
            return true;
        }
        String providerToolCode = chatToolResolver.getProviderToolCode(toolName);
        return providerToolCode != null && providerToolCode.startsWith(
                com.auraboot.framework.aurabot.skill.provider.AuraBotSkillToolProvider.PROVIDER_CODE
                        + ":");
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

    private String effectiveRunPid(PendingToolSnapshot pending, String fallback) {
        if (pending != null && pending.getRunPid() != null && !pending.getRunPid().isBlank()) {
            return pending.getRunPid();
        }
        return fallback;
    }

    private ProviderConfig resolveResumeProviderConfig(PendingToolSnapshot pending) {
        if (pending == null) {
            return null;
        }
        try {
            return llmProviderFactory.resolveConfig(pending.getTenantId(), pending.getProviderCode());
        } catch (RuntimeException e) {
            log.warn("Failed to resolve resume provider config: provider={}, error={}",
                    pending.getProviderCode(), safeExceptionMessage(e));
            return null;
        }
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

    private void suspendForAurabotSkill(TurnContext ctx,
                                        PendingToolSnapshot basis,
                                        List<LlmChatRequest.Message> messages,
                                        String newToolId,
                                        String toolName,
                                        Map<String, Object> input,
                                        Map<String, Object> markerResult,
                                        int round) {
        String description = buildToolDescription(toolName);

        Map<String, Object> extension = new LinkedHashMap<>();
        extension.put("_aurabot_skill", true);
        extension.put("previewToken", markerResult.get("previewToken"));
        extension.put("preview", markerResult.get("preview"));
        extension.put("riskLevel", markerResult.get("riskLevel"));

        pendingToolStore.storePending(ctx.turnId(), pendingToolSnapshotFactory.buildFromBasis(
                basis,
                PendingToolSnapshotFactory.BasisSnapshot.builder()
                        .ctx(ctx)
                        .toolId(newToolId)
                        .toolName(toolName)
                        .input(input)
                        .description(description)
                        .runPid(effectiveRunPid(basis, ctx.turnId()))
                        .messages(messages)
                        .currentLoop(basis.getCurrentLoop() + round + 1)
                        .extension(extension)
                        .build()));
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

}

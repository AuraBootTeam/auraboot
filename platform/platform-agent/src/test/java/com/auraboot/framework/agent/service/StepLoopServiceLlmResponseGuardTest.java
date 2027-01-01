package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.dto.AgentPlanStep;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.metrics.ParallelToolMetrics;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.runtime.DurableWorkflowCheckpointStore;
import com.auraboot.framework.agent.runtime.LlmResponseGuard;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("StepLoopService LLM response guard")
class StepLoopServiceLlmResponseGuardTest {

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
    void unverifiedWriteStopsBeforeModelCanRepeatIt(boolean direct) throws Exception {
        ToolLoopService tools = mock(ToolLoopService.class);
        when(tools.executeToolCall(any(), anyString(), anyString(), anyString(),
                anyString(), anyMap(), any(), any())).thenReturn("{\"success\":false,\"errorCode\":\"unverified_command\",\"retryable\":false}");
        var service = newService(persistentMapper(), mock(AgentApprovalGateService.class), tools);
        var provider = mock(LlmProvider.class);
        when(provider.chat(any(), any(), any())).thenReturn(toolUseResponse("use", "save"));
        var step = new AgentPlanStep(0, direct ? "Execute task directly" : "Save customer");
        var result = service.executePlanSteps(List.of(step), 0, 1L, "run", "task", "agent", "system", "user",
                List.of(AgentToolDefinition.builder().name("save").build()), Map.of("model", "test"),
                Map.of(), provider, providerConfig(), null, false);
        assertThat(result.success).isFalse();
        assertThat(result.failureReason).startsWith("PARTIAL: unverified command");
        org.mockito.Mockito.verify(provider).chat(any(), any(), any());
    }

    @Test void largeQueryResultsKeepCountsAndBoundedPreview() throws Exception {
        var json = new ObjectMapper();
        String raw = json.writeValueAsString(Map.of("total", 550, "records",
                java.util.Collections.nCopies(50, Map.of("value", "x".repeat(200)))));
        var compact = newService().contextResult(raw, "call-a");
        assertThat(compact.length()).isLessThan(6000);
        var tree = json.readTree(compact);
        assertThat(tree.path("total").asInt()).isEqualTo(550);
        assertThat(tree.path("records").size()).isEqualTo(5);
        assertThat(tree.path("toolUseId").asText()).isEqualTo("call-a");
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"max_tokens,false", "unknown,false", "end_turn,true"})
    void onlyCompleteAnswersCanFinish(String reason, boolean success) throws Exception {
        var provider = mock(LlmProvider.class);
        when(provider.chat(any(), anyString(), anyString())).thenReturn(LlmChatResponse.builder()
                .stopReason(reason).content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("text").text("answer").build())).build());
        var result = newService().executeAgentLoop(1L, "r", "t", "a", "system", "user",
                List.of(), Map.of("model", "m"), provider, providerConfig(), null);
        assertThat(result.success).isEqualTo(success);
        if (!success) {
            assertThat(result.failureReason).startsWith("PARTIAL");
            assertThat(result.lastResponse).isNull();
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
    void budgetStopsBeforeDispatch(boolean direct) throws Exception {
        var provider = mock(LlmProvider.class);
        var tools = mock(ToolLoopService.class);
        when(provider.chat(any(), anyString(), anyString())).thenReturn(LlmChatResponse.builder()
                .stopReason("tool_use").content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("tool_use").id("id").name("write").input(Map.of()).build())).build());
        when(provider.estimateCost(any(), org.mockito.ArgumentMatchers.anyInt(),
                org.mockito.ArgumentMatchers.anyInt(), org.mockito.ArgumentMatchers.anyInt(),
                org.mockito.ArgumentMatchers.anyInt())).thenReturn(2.0);
        var step = new AgentPlanStep(0, direct ? "Execute task directly" : "write");
        var result = newService(persistentMapper(), mock(AgentApprovalGateService.class), tools)
                .executePlanSteps(List.of(step), 0, 1L, "r", "t", "a", "system", "user",
                        List.of(), Map.of("model", "m", "guardrails", "{\"maxCostPerRun\":1}"),
                        provider, providerConfig(), null, false);
        assertThat(result.success).isFalse();
        assertThat(result.failureReason).isEqualTo("BUDGET_EXCEEDED");
        assertThat(step.getStatus()).isEqualTo(AgentPlanStep.StepStatus.FAILED);
        verifyNoInteractions(tools);
        verify(provider, times(1)).chat(any(), anyString(), anyString());
    }

    @Test
    void plannedBusinessToolNeedsReceipt() throws Exception {
        var provider = mock(LlmProvider.class);
        when(provider.chat(any(), anyString(), anyString())).thenReturn(LlmChatResponse.builder()
                .stopReason("end_turn").content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("text").text("created").build())).build());
        var step = new AgentPlanStep(0, "create");
        step.setToolCode("create");
        var result = newService(persistentMapper()).executePlanSteps(List.of(step), 0, 1L, "r", "t", "a",
                "system", "user", List.of(), Map.of("model", "m"), provider, providerConfig(), null, false);
        assertThat(result.failureReason).contains("missing receipt");
        assertThat(result.success).isFalse();
    }

    @Test
    @DisplayName("executeAgentLoop fails clearly when provider returns null")
    void executeAgentLoop_providerReturnsNull_throwsEmptyLlmResponse() throws Exception {
        StepLoopService service = newService();
        LlmProvider provider = mock(LlmProvider.class);
        when(provider.chat(any(LlmChatRequest.class), anyString(), anyString())).thenReturn(null);

        assertThatThrownBy(() -> service.executeAgentLoop(
                1L,
                "run-pid",
                "task-pid",
                "aurabot",
                "system",
                "user",
                List.of(),
                Map.of("model", "claude-sonnet-4-6"),
                provider,
                providerConfig(),
                null))
                .isInstanceOf(LlmResponseGuard.EmptyLlmResponseException.class)
                .hasMessage("Empty response from LLM during ACP agent loop");
    }

    @Test
    @DisplayName("attemptReplan treats empty provider response as no replan")
    void attemptReplan_providerReturnsEmptyContent_returnsFalse() throws Exception {
        StepLoopService service = newService();
        LlmProvider provider = mock(LlmProvider.class);
        when(provider.chat(any(LlmChatRequest.class), anyString(), anyString()))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("end_turn")
                        .content(List.of())
                        .build());

        List<AgentPlanStep> plan = new java.util.ArrayList<>();
        plan.add(new AgentPlanStep(0, "failed step"));
        plan.add(new AgentPlanStep(1, "remaining step"));

        assertThat(service.attemptReplan(
                plan,
                0,
                "failure",
                provider,
                providerConfig(),
                "claude-sonnet-4-6",
                "system",
                List.of(),
                List.of(),
                null))
                .isFalse();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"max_tokens", "end_turn"})
    void replanPreservesOriginalStepsUnlessTheMachineReplyCompleted(String stopReason) throws Exception {
        StepLoopService service = newService();
        LlmProvider provider = mock(LlmProvider.class);
        when(provider.chat(any(LlmChatRequest.class), anyString(), anyString()))
                .thenReturn(LlmChatResponse.builder().stopReason(stopReason)
                        .content(List.of(LlmChatResponse.ContentBlock.builder().type("text")
                                .text("[{\"description\":\"Replacement step\",\"toolCode\":null,\"requiresApproval\":false}]")
                                .build())).build());
        AgentPlanStep remaining = new AgentPlanStep(1, "Original remaining step");
        List<AgentPlanStep> plan = new java.util.ArrayList<>(List.of(new AgentPlanStep(0, "Failed step"), remaining));
        boolean replanned = service.attemptReplan(plan, 0, "failure", provider, providerConfig(), "model",
                "system", List.of(), List.of(), null);
        assertThat(replanned).isEqualTo("end_turn".equals(stopReason));
        assertThat(plan).hasSize(2);
        if (replanned) assertThat(plan.get(1).getDescription()).isEqualTo("Replacement step");
        else assertThat(plan.get(1)).isSameAs(remaining);
        verify(provider, times(1)).chat(any(LlmChatRequest.class), anyString(), anyString());
    }

    @Test
    @DisplayName("executePlanSteps propagates plan persistence failures")
    void executePlanSteps_planPersistenceFailure_propagates() throws Exception {
        DynamicDataMapper dynamicDataMapper = mock(DynamicDataMapper.class);
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of());
        when(dynamicDataMapper.updateWithJsonb(anyString(), anyMap(), anyMap(), anySet()))
                .thenThrow(new RuntimeException("database unavailable"));
        StepLoopService service = newService(dynamicDataMapper);
        LlmProvider provider = mock(LlmProvider.class);
        when(provider.chat(any(LlmChatRequest.class), anyString(), anyString()))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("end_turn")
                        .content(List.of(LlmChatResponse.ContentBlock.builder()
                                .type("text")
                                .text("step complete")
                                .build()))
                        .build());

        assertThatThrownBy(() -> service.executePlanSteps(
                new java.util.ArrayList<>(List.of(new AgentPlanStep(0, "Run one step"))),
                0,
                1L,
                "run-pid",
                "task-pid",
                "aurabot",
                "system",
                "user",
                List.of(),
                Map.of("model", "claude-sonnet-4-6"),
                Map.of(),
                provider,
                providerConfig(),
                null,
                false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Plan persistence failed")
                .hasMessageContaining("run-pid")
                .hasRootCauseMessage("database unavailable");
    }

    @Test
    @DisplayName("executePlanSteps clears StepContext when approval pauses the run")
    void executePlanSteps_approvalPending_clearsStepContext() {
        AgentApprovalGateService approvalGate = mock(AgentApprovalGateService.class);
        when(approvalGate.checkAndRequestApproval(any(), anyString(), anyString(), anyString(), anyString(), anyMap(), anyBoolean()))
                .thenReturn("approval-pid");
        StepLoopService service = newService(persistentMapper(), approvalGate, mock(ToolLoopService.class));

        AgentPlanStep step = new AgentPlanStep(0, "Needs approval");
        step.setRequiresApproval(true);
        step.setToolCode("dangerous_tool");

        assertThatThrownBy(() -> service.executePlanSteps(
                new java.util.ArrayList<>(List.of(step)),
                0,
                1L,
                "run-pid",
                "task-pid",
                "aurabot",
                "system",
                "user",
                List.of(),
                Map.of("model", "claude-sonnet-4-6"),
                Map.of(),
                mock(LlmProvider.class),
                providerConfig(),
                null,
                false))
                .isInstanceOf(AgentApprovalPendingException.class);

        assertThat(StepContext.getStepIndex())
                .as("StepContext must not leak step index onto the executor thread after suspension")
                .isNull();
    }

    @Test
    @DisplayName("executePlanSteps fails when a step exhausts tool-use rounds without final answer")
    void executePlanSteps_toolUseRoundsExhausted_failsStepInsteadOfCompleting() throws Exception {
        ToolLoopService toolLoopService = mock(ToolLoopService.class);
        when(toolLoopService.executeToolCall(any(), anyString(), anyString(), anyString(),
                anyString(), anyMap(), any(), any()))
                .thenReturn("{\"success\":true}");
        StepLoopService service = newService(persistentMapper(), mock(AgentApprovalGateService.class), toolLoopService);

        LlmProvider provider = mock(LlmProvider.class);
        when(provider.chat(any(LlmChatRequest.class), anyString(), anyString()))
                .thenReturn(toolUseResponse("tool-use-1", "lookup_customer"));

        AgentToolDefinition tool = AgentToolDefinition.builder()
                .name("lookup_customer")
                .description("Lookup customer")
                .inputSchema(Map.of("type", "object"))
                .build();
        AgentPlanStep step = new AgentPlanStep(0, "Lookup the customer");

        assertThatThrownBy(() -> service.executePlanSteps(
                new java.util.ArrayList<>(List.of(step)),
                0,
                1L,
                "run-pid",
                "task-pid",
                "aurabot",
                "system",
                "user",
                List.of(tool),
                Map.of("model", "claude-sonnet-4-6"),
                Map.of(),
                provider,
                providerConfig(),
                null,
                false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Tool loop exceeded maximum rounds for plan step 0");

        assertThat(step.getStatus()).isEqualTo(AgentPlanStep.StepStatus.FAILED);
        assertThat(StepContext.getStepIndex()).isNull();
    }

    @Test
    @DisplayName("executePlanSteps pauses when a tool result requires approval")
    void executePlanSteps_toolResultApprovalRequired_pausesRun() throws Exception {
        ToolLoopService toolLoopService = mock(ToolLoopService.class);
        when(toolLoopService.executeToolCall(any(), anyString(), anyString(), anyString(),
                anyString(), anyMap(), any(), any()))
                .thenReturn("{\"success\":false,\"approvalRequired\":true,"
                        + "\"approvalPid\":\"approval-1\",\"message\":\"Approval required\"}");
        StepLoopService service = newService(persistentMapper(), mock(AgentApprovalGateService.class), toolLoopService);

        LlmProvider provider = mock(LlmProvider.class);
        when(provider.chat(any(LlmChatRequest.class), anyString(), anyString()))
                .thenReturn(toolUseResponse("tool-use-1", "custom:send_customer_reply"))
                .thenReturn(endTurnResponse("incorrectly completed"));

        AgentToolDefinition tool = AgentToolDefinition.builder()
                .name("custom:send_customer_reply")
                .description("Send customer reply")
                .inputSchema(Map.of("type", "object"))
                .requiresApproval(true)
                .build();
        AgentPlanStep step = new AgentPlanStep(0, "Send the approved customer reply");

        assertThatThrownBy(() -> service.executePlanSteps(
                new java.util.ArrayList<>(List.of(step)),
                0,
                1L,
                "run-pid",
                "task-pid",
                "aurabot",
                "system",
                "user",
                List.of(tool),
                Map.of("model", "claude-sonnet-4-6"),
                Map.of(),
                provider,
                providerConfig(),
                null,
                false))
                .isInstanceOf(AgentApprovalPendingException.class)
                .satisfies(t -> assertThat(((AgentApprovalPendingException) t).getApprovalPid())
                        .isEqualTo("approval-1"));

        assertThat(step.getStatus()).isEqualTo(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        assertThat(step.getOutput())
                .containsEntry("approvalPid", "approval-1")
                .containsEntry("approvalToolName", "custom:send_customer_reply")
                .containsEntry("approvalInput", Map.of("id", "cust-1"));
        assertThat(StepContext.getStepIndex()).isNull();
        verify(provider, times(1)).chat(any(LlmChatRequest.class), anyString(), anyString());
    }

    @Test
    @DisplayName("executePlanSteps resumes only the approved input and preserves later same-tool approval")
    void executePlanSteps_resumedApprovalTool_executesApprovedInput() throws Exception {
        ToolLoopService toolLoopService = mock(ToolLoopService.class);
        when(toolLoopService.executeApprovedToolCall(any(), anyString(), anyString(), anyString(),
                anyString(), anyMap(), anyList(), any(), eq("approval-1")))
                .thenReturn("{\"success\":true,\"sendLogId\":123}");
        AgentApprovalGateService gate = mock(AgentApprovalGateService.class);
        when(gate.checkAndRequestApproval(eq(1L), eq("resume-run"), eq("task-pid"), eq("custom:send_customer_reply"), anyString(), eq(Map.of("stepIndex", 1)), eq(true))).thenReturn("approval-2");
        StepLoopService service = newService(persistentMapper(), gate, toolLoopService);

        Map<String, Object> approvedInput = Map.of(
                "recipient_email", "customer@example.com",
                "reply_subject", "Re: Case",
                "reply_body", "Approved reply");
        AgentPlanStep awaiting = new AgentPlanStep(0, "Approval paused while sending reply");
        awaiting.setStatus(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        awaiting.setOutput(Map.of(
                "status", "approval_pending",
                "approvalPid", "approval-1",
                "approvalToolName", "custom:send_customer_reply",
                "approvalInput", approvedInput));
        AgentPlanStep duplicateSendStep = new AgentPlanStep(1, "Send the reply");
        duplicateSendStep.setToolCode("custom:send_customer_reply");
        duplicateSendStep.setToolInput(Map.of("recipient_email", "another@example.com"));
        duplicateSendStep.setRequiresApproval(true);

        AgentToolDefinition approvalTool = AgentToolDefinition.builder()
                .name("custom:send_customer_reply")
                .description("Send customer reply")
                .inputSchema(Map.of("type", "object"))
                .toolType("custom")
                .requiresApproval(true)
                .build();
        LlmProvider provider = mock(LlmProvider.class);
        List<AgentPlanStep> plan = new java.util.ArrayList<>(List.of(awaiting, duplicateSendStep));

        assertThatThrownBy(() -> service.executePlanSteps(
                plan,
                0,
                1L,
                "resume-run",
                "task-pid",
                "aurabot",
                "system",
                "user",
                List.of(approvalTool),
                Map.of("model", "claude-sonnet-4-6"),
                Map.of(),
                provider,
                providerConfig(),
                null,
                true)).isInstanceOf(AgentApprovalPendingException.class);

        assertThat(awaiting.getStatus()).isEqualTo(AgentPlanStep.StepStatus.COMPLETED);
        assertThat(awaiting.getOutput()).containsEntry("status", "success");
        assertThat(duplicateSendStep.getStatus()).isEqualTo(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        assertThat(duplicateSendStep.getResult()).isNull();
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<AgentToolDefinition>> toolsCaptor = ArgumentCaptor.forClass(List.class);
        verify(toolLoopService).executeApprovedToolCall(eq(1L), eq("resume-run"), eq("task-pid"), eq("aurabot"),
                eq("custom:send_customer_reply"), eq(approvedInput), toolsCaptor.capture(), any(), eq("approval-1"));
        assertThat(toolsCaptor.getValue())
                .filteredOn(t -> "custom:send_customer_reply".equals(t.getName()))
                .singleElement()
                .satisfies(t -> assertThat(t.isRequiresApproval()).isTrue());
        verify(gate, never()).consumeResumeGrant(any(), any(), any(), any(), any());
        verifyNoInteractions(provider);
    }

    @Test
    void savedApprovalForAnUnavailableToolCannotDispatch() {
        var tools = mock(ToolLoopService.class);
        var gate = mock(AgentApprovalGateService.class);
        var service = newService(persistentMapper(), gate, tools);
        var step = new AgentPlanStep(0, "Execute task directly");
        step.setStatus(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        step.setOutput(Map.of("approvalPid", "pending", "approvalToolName", "write", "approvalInput", Map.of("value", "changed")));
        var provider = mock(LlmProvider.class);
        assertThatThrownBy(() -> service.executePlanSteps(new java.util.ArrayList<>(List.of(step)), 0,
                1L, "run", "task", "aurabot", "system", "user", List.of(), Map.of(), Map.of(), provider,
                providerConfig(), null, true)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        assertThat(step.getStatus()).isEqualTo(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        verifyNoInteractions(tools, provider);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"{\"success\":false,\"error\":\"denied\"}", "Error: provider rejected"})
    @org.junit.jupiter.params.provider.NullSource
    void failedApprovedToolPersistsFailureAndStopsLaterSteps(String result) {
        var tools = mock(ToolLoopService.class);
        when(tools.executeApprovedToolCall(any(), anyString(), anyString(), anyString(), anyString(), anyMap(), any(), any(), eq("approved")))
                .thenReturn(result);
        var gate = mock(AgentApprovalGateService.class);
        var mapper = persistentMapper();
        var service = newService(mapper, gate, tools);
        var step = new AgentPlanStep(0, "Approved action");
        step.setStatus(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        step.setOutput(Map.of("approvalPid", "approved", "approvalToolName", "write", "approvalInput", Map.of("value", "one")));
        var later = new AgentPlanStep(1, "Follow-up action");
        var previousStatus = later.getStatus();
        var provider = mock(LlmProvider.class);
        var available = AgentToolDefinition.builder().name("write").toolType("custom")
                .requiresApproval(true).build();
        assertThatThrownBy(() -> service.executePlanSteps(new java.util.ArrayList<>(List.of(step, later)), 0,
                1L, "run", "task", "aurabot", "system", "user", List.of(available), Map.of(), Map.of(), provider,
                providerConfig(), null, true)).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Approved tool execution failed");
        assertThat(step.getStatus()).isEqualTo(AgentPlanStep.StepStatus.FAILED);
        assertThat(step.getOutput()).containsEntry("status", "failed").containsEntry("approvalPid", "approved");
        assertThat(step.getFinishedAt()).isNotNull();
        assertThat(later.getStatus()).isEqualTo(previousStatus);
        verify(mapper).updateWithJsonb(anyString(), anyMap(), anyMap(), anySet());
        verifyNoInteractions(provider);
        assertThat(StepContext.getStepIndex()).isNull();
    }

    private StepLoopService newService() {
        DynamicDataMapper dynamicDataMapper = mock(DynamicDataMapper.class);
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of());
        return newService(dynamicDataMapper);
    }

    private StepLoopService newService(DynamicDataMapper dynamicDataMapper) {
        return newService(dynamicDataMapper, mock(AgentApprovalGateService.class), mock(ToolLoopService.class));
    }

    private StepLoopService newService(DynamicDataMapper dynamicDataMapper,
                                       AgentApprovalGateService approvalGate,
                                       ToolLoopService toolLoopService) {
        return new StepLoopService(org.mockito.Mockito.mock(AgentRunTerminalStore.class),
                toolLoopService,
                dynamicDataMapper,
                new ObjectMapper().registerModule(new JavaTimeModule()),
                mock(LlmProviderFactory.class),
                mock(AiTraceService.class),
                approvalGate,
                new AgentProperties(),
                Runnable::run,
                mock(ParallelToolMetrics.class),
                mock(DurableWorkflowCheckpointStore.class));
    }

    private DynamicDataMapper persistentMapper() {
        DynamicDataMapper dynamicDataMapper = mock(DynamicDataMapper.class);
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of());
        when(dynamicDataMapper.updateWithJsonb(anyString(), anyMap(), anyMap(), anySet())).thenReturn(1);
        return dynamicDataMapper;
    }

    private LlmChatResponse toolUseResponse(String id, String toolName) {
        return LlmChatResponse.builder()
                .stopReason("tool_use")
                .content(List.of(
                        LlmChatResponse.ContentBlock.builder()
                                .type("tool_use")
                                .id(id)
                                .name(toolName)
                                .input(Map.of("id", "cust-1"))
                                .build()))
                .build();
    }

    private LlmChatResponse endTurnResponse(String text) {
        return LlmChatResponse.builder()
                .stopReason("end_turn")
                .content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("text")
                        .text(text)
                        .build()))
                .build();
    }

    private LlmProviderFactory.ProviderConfig providerConfig() {
        return LlmProviderFactory.ProviderConfig.builder()
                .providerCode("anthropic")
                .apiKey("sk-test")
                .baseUrl("https://api.anthropic.com")
                .defaultModel("claude-sonnet-4-6")
                .maxTokens(4096)
                .build();
    }
}

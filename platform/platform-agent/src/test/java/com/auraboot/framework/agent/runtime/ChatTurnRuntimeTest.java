package com.auraboot.framework.agent.runtime;

import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.dto.LlmChunk;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.auraboot.framework.agent.runtime.context.AgentContextBlock;
import com.auraboot.framework.agent.runtime.context.AgentContextProvenance;
import com.auraboot.framework.agent.runtime.context.AgentContextSensitivity;
import com.auraboot.framework.agent.runtime.context.AgentContextSource;
import com.auraboot.framework.agent.runtime.policy.ExecutionEnvelope;
import com.auraboot.framework.conversation.ResponseSink;
import com.auraboot.framework.conversation.TurnContext;
import com.auraboot.framework.conversation.TurnOutcome;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import reactor.core.publisher.Flux;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("ChatTurnRuntime")
class ChatTurnRuntimeTest {

    private final ChatTurnRuntime runtime = new ChatTurnRuntime();

    @ParameterizedTest
    @CsvSource({"max_tokens,true", "tool_use,true", "end_turn,true", "max_tokens,false"})
    void truncatedToolCallsNeverReachExecutionButPartialChatRemainsVisible(String stopReason, boolean tool)
            throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        var reply = tool ? toolUseResponse() : response("partial answer");
        reply.setStopReason(stopReason);
        if (tool) reply.getContent().get(0).setName("nq:crm_customer_stats");
        when(provider.chat(any(), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(reply).thenReturn(response("complete answer"));
        var messages = new ArrayList<LlmChatRequest.Message>();
        messages.add(LlmChatRequest.Message.text("user", "Look up A-1"));
        var definition = ToolDefinition.builder().toolCode("nq:crm_customer_stats").toolType("dsl_query")
                .riskLevel("L0").build();
        var callbacks = new PolicyCallbacks(null);
        var outcome = runtime.runToolLoop(new ChatTurnRuntime.ChatToolLoopSpec(
                new TurnContext("turn-truncation", 1L, 2L, null, null, "aurabot",
                        null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                "aurabot", provider, "test", "sk-test", "https://llm.test", "truncation test",
                "test-model", "system", 256, messages,
                List.of(LlmChatRequest.Tool.builder().name("nq:crm_customer_stats").inputSchema(Map.of("type", "object")).build()),
                List.of(definition), null, null, "session-truncation", sink, false, false, 2, null,
                "trace-truncation", null), callbacks);
        boolean truncatedTool = tool && "max_tokens".equals(stopReason);
        assertThat(callbacks.executeCalls).isEqualTo(tool && !truncatedTool ? 1 : 0);
        assertThat(callbacks.confirmationPendings).isEmpty();
        if (truncatedTool) {
            assertThat(outcome).isInstanceOf(TurnOutcome.Failed.class);
            assertThat(sink.donePayloads).isEmpty();
            assertThat(sink.toolResults).isEmpty();
            assertThat(messages).hasSize(1);
        } else {
            assertThat(outcome).isInstanceOf(TurnOutcome.Success.class);
            assertThat(sink.donePayloads).containsExactly(tool ? "complete answer" : "partial answer");
        }
        verify(provider, times(tool && !truncatedTool ? 2 : 1))
                .chat(any(), eq("sk-test"), eq("https://llm.test"));
    }

    @Test
    @DisplayName("callProvider rejects empty provider responses before callers read tokens or content")
    void callProvider_emptyResponse_throwsSharedGuardFailure() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        LlmChatRequest request = LlmChatRequest.builder().model("test-model").build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(null);

        assertThatThrownBy(() -> runtime.callProvider(
                provider, request, "sk-test", "https://llm.test", "named-agent chat"))
                .isInstanceOf(LlmResponseGuard.EmptyLlmResponseException.class)
                .hasMessage("Empty response from LLM during named-agent chat");
    }

    @Test
    @DisplayName("callProvider returns valid responses and passes transport config through")
    void callProvider_validResponse_returnsProviderResponse() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        LlmChatRequest request = LlmChatRequest.builder().model("test-model").build();
        LlmChatResponse response = response("hello");
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(response);

        assertThat(runtime.callProvider(provider, request, "sk-test", "https://llm.test", "named-agent chat"))
                .isSameAs(response);
        verify(provider).chat(request, "sk-test", "https://llm.test");
    }

    @Test
    @DisplayName("streamFinalResponse emits sanitized text and done once")
    void streamFinalResponse_validResponse_emitsTextAndDone() {
        RecordingSink sink = new RecordingSink();
        LlmChatResponse response = response("<think>private</think> visible answer");

        TurnOutcome outcome = runtime.streamFinalResponse(response, sink, "trace-1");

        assertThat(sink.textChunks).containsExactly("visible answer");
        assertThat(sink.donePayloads).containsExactly("visible answer");
        assertThat(sink.doneTraceIds).containsExactly("trace-1");
        assertThat(outcome)
                .isEqualTo(new TurnOutcome.Success("visible answer", Map.of()));
    }

    @Test
    void holdsAllDeltasUntilTheVerifierHasApprovedTheFinalPayload() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        LlmChatRequest request = LlmChatRequest.builder().model("test-model").build();
        RecordingSink sink = new RecordingSink();
        when(provider.streamChat(request, "key", "url")).thenReturn(Flux.just(
                LlmChunk.delta(0, "wrong "), LlmChunk.delta(1, "value"),
                LlmChunk.done(2, LlmChatResponse.builder().stopReason("end_turn").build())));
        TurnOutcome result = runtime.streamProviderResponse(provider, request, "key", "url", sink, "t", text -> {
            assertThat(sink.textChunks).isEmpty();
            assertThat(text).isEqualTo("wrong value");
            return "verified";
        });
        assertThat(sink.textChunks).containsExactly("verified");
        assertThat(sink.donePayloads).containsExactly("verified");
        assertThat(((TurnOutcome.Success) result).finalResponse()).isEqualTo("verified");
    }

    @Test
    @DisplayName("streamProviderResponse filters reasoning tags and emits aggregate metadata")
    void streamProviderResponse_filtersReasoningTagsAndEmitsAggregateMetadata() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        LlmChatRequest request = LlmChatRequest.builder().model("test-model").build();
        RecordingSink sink = new RecordingSink();
        LlmChatResponse aggregate = LlmChatResponse.builder()
                .stopReason("end_turn")
                .warnings(List.of("max_tokens adjusted"))
                .content(List.of(
                        LlmChatResponse.ContentBlock.builder()
                                .type("thinking")
                                .thinking("private reasoning")
                                .signature("sig-1")
                                .build(),
                        LlmChatResponse.ContentBlock.builder()
                                .type("text")
                                .text("Visible <think>hidden</think> answer")
                                .build()))
                .build();
        when(provider.streamChat(request, "sk-test", "https://llm.test"))
                .thenReturn(Flux.just(
                        LlmChunk.delta(0, "Visible <thi"),
                        LlmChunk.delta(1, "nk>hidden</thi"),
                        LlmChunk.delta(2, "nk> answer"),
                        LlmChunk.done(3, aggregate)));

        TurnOutcome outcome = runtime.streamProviderResponse(
                provider, request, "sk-test", "https://llm.test", sink, "trace-3");

        assertThat(sink.textChunks).containsExactly("Visible ", " answer");
        assertThat(sink.donePayloads).containsExactly("Visible  answer");
        assertThat(sink.doneTraceIds).containsExactly("trace-3");
        assertThat(sink.warnings).containsExactly("max_tokens adjusted");
        assertThat(sink.thinkingContents).containsExactly("private reasoning");
        assertThat(sink.thinkingSignatures).containsExactly("sig-1");
        assertThat(outcome).isEqualTo(new TurnOutcome.Success("Visible  answer", Map.of()));
        verify(provider).streamChat(request, "sk-test", "https://llm.test");
    }

    @Test
    @DisplayName("completeFinalResponse appends assistant tape before persistence and streaming")
    void completeFinalResponse_appendsAssistantTapeBeforePersistingAndStreaming() {
        RecordingSink sink = new RecordingSink();
        LlmChatResponse response = response("final answer");
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder()
                .role("user")
                .content("question")
                .build());
        List<List<LlmChatRequest.Message>> persisted = new ArrayList<>();

        TurnOutcome outcome = runtime.completeFinalResponse(response, messages, persisted::add, sink, "trace-2");

        assertThat(messages).hasSize(2);
        assertThat(messages.get(1).getRole()).isEqualTo("assistant");
        assertThat(messages.get(1).getContent()).isInstanceOf(List.class);
        assertThat(persisted).containsExactly(messages);
        assertThat(sink.textChunks).containsExactly("final answer");
        assertThat(sink.donePayloads).containsExactly("final answer");
        assertThat(sink.doneTraceIds).containsExactly("trace-2");
        assertThat(outcome).isEqualTo(new TurnOutcome.Success("final answer", Map.of()));
    }

    @Test
    @DisplayName("recordToolUseResponse appends assistant tool-use tape")
    void recordToolUseResponse_appendsAssistantToolUseTape() {
        LlmChatResponse response = toolUseResponse();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("run tool").build());

        runtime.recordToolUseResponse(response, messages);

        assertThat(messages).hasSize(2);
        assertThat(messages.get(1).getRole()).isEqualTo("assistant");
        assertThat(messages.get(1).getContent()).isInstanceOf(List.class);
    }

    @Test
    @DisplayName("completeToolResultRound appends tool-result tape before persistence")
    void completeToolResultRound_appendsToolResultTapeBeforePersistence() {
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("run tool").build());
        LlmChatRequest.ContentBlock toolResult = new LlmChatRequest.ContentBlock();
        toolResult.setType("tool_result");
        toolResult.setToolUseId("tool-1");
        toolResult.setResult("{\"success\":true}");
        List<List<LlmChatRequest.Message>> persisted = new ArrayList<>();

        runtime.completeToolResultRound(List.of(toolResult), messages, persisted::add);

        assertThat(messages).hasSize(2);
        assertThat(messages.get(1).getRole()).isEqualTo("user");
        assertThat(messages.get(1).getContent()).isEqualTo(List.of(toolResult));
        assertThat(persisted).containsExactly(messages);
    }

    @ParameterizedTest
    @CsvSource({
            "get_customer_update, DSL_COMMAND", "list_customer_update, DSL_COMMAND", "nq_customer_update, DSL_COMMAND",
            "get_customer_update, API_CALL", "list_customer_update, API_CALL", "nq_customer_update, API_CALL",
            "get_customer_update, MCP", "list_customer_update, MCP", "nq_customer_update, MCP"
    })
    @DisplayName("runToolLoop trusts tool blocks over an inconsistent provider stop reason")
    void runToolLoop_readOnlyEnvelopeDeniesWriteToolBeforeExecution(String toolName, String toolType) throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("delete customer C-1").build());
        LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                .name(toolName)
                .description("Delete customer")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition writeDefinition = ToolDefinition.builder()
                .toolCode(toolName)
                .toolName("Delete customer")
                .toolType(toolType)
                .requiredPermissions(java.util.Set.of("customers.manage"))
                .riskLevel("L2")
                .requiresApproval(false)
                .requiresConfirmation(false)
                .build();
        LlmChatResponse toolUse = LlmChatResponse.builder()
                // Some OpenAI-compatible providers have returned a tool call
                // alongside finish_reason=stop. The block is authoritative:
                // treating this as a final response strands the turn with no text.
                .stopReason("end_turn")
                .content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("tool_use")
                        .id("tool-1")
                        .name(toolName)
                        .input(Map.of("pid", "C-1"))
                        .build()))
                .build();
        LlmChatResponse finalResponse = response("I cannot delete records in read-only mode.");
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(toolUse)
                .thenReturn(finalResponse);
        PolicyCallbacks callbacks = new PolicyCallbacks(ExecutionEnvelope.readOnlyCatalog());

        TurnOutcome outcome = runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-1", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "policy test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(writeTool),
                        List.of(writeDefinition),
                        java.util.Set.of("customers.manage"),
                        null,
                        "session-1",
                        sink,
                        false,
                        false,
                        2,
                        null,
                        "trace-1",
                        null),
                callbacks);

        assertThat(callbacks.executeCalls).isZero();
        assertThat(sink.toolResults).hasSize(1);
        assertThat(sink.toolResults.get(0)).containsEntry("success", false);
        assertThat(String.valueOf(sink.toolResults.get(0).get("error")))
                .contains("not available in the current execution envelope");
        assertThat(outcome).isEqualTo(new TurnOutcome.Success(
                "I cannot delete records in read-only mode.", Map.of()));
    }

    @Test
    @DisplayName("runToolLoop filters write tools out of the pre-model catalog inside read-only envelope")
    void runToolLoop_filtersWriteToolsBeforeModelCall() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("summarize customers").build());
        LlmChatRequest.Tool readTool = LlmChatRequest.Tool.builder()
                .name("nq:crm_customer_stats")
                .description("Customer stats")
                .inputSchema(Map.of("type", "object"))
                .build();
        LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                .name("cmd:crm_customer_delete")
                .description("Delete customer")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition readDefinition = ToolDefinition.builder()
                .toolCode("nq:crm_customer_stats")
                .toolType("dsl_query")
                .riskLevel("L0")
                .build();
        ToolDefinition writeDefinition = ToolDefinition.builder()
                .toolCode("cmd:crm_customer_delete")
                .toolType("dsl_command")
                .riskLevel("L2")
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(response("Customer stats are available."));
        PolicyCallbacks callbacks = new PolicyCallbacks(ExecutionEnvelope.readOnlyCatalog());

        runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-2", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "catalog policy test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(readTool, writeTool),
                        List.of(readDefinition, writeDefinition),
                        null,
                        null,
                        "session-2",
                        sink,
                        false,
                        false,
                        1,
                        null,
                        "trace-2",
                        null),
                callbacks);

        ArgumentCaptor<LlmChatRequest> requestCaptor = ArgumentCaptor.forClass(LlmChatRequest.class);
        verify(provider).chat(requestCaptor.capture(), eq("sk-test"), eq("https://llm.test"));
        assertThat(requestCaptor.getValue().getTools())
                .extracting(LlmChatRequest.Tool::getName)
                .containsExactly("nq:crm_customer_stats");
    }

    @Test
    @DisplayName("runToolLoop applies caller catalog ACL before exposing tools to the model")
    void runToolLoop_appliesCallerCatalogAclBeforeModelCall() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("summarize and update customers").build());
        LlmChatRequest.Tool readTool = LlmChatRequest.Tool.builder()
                .name("nq:crm_customer_stats")
                .description("Customer stats")
                .inputSchema(Map.of("type", "object"))
                .build();
        LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                .name("cmd:crm_customer_update")
                .description("Update customer")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition readDefinition = ToolDefinition.builder()
                .toolCode("nq:crm_customer_stats")
                .toolType("dsl_query")
                .riskLevel("L0")
                .build();
        ToolDefinition writeDefinition = ToolDefinition.builder()
                .toolCode("cmd:crm_customer_update")
                .toolType("dsl_command")
                .riskLevel("L2")
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(response("Customer stats are available."));
        PolicyCallbacks callbacks = new PolicyCallbacks(ExecutionEnvelope.writeCatalogWithGate()) {
            @Override
            public boolean allowToolInCatalog(ChatTurnRuntime.ChatToolLoopRound round, ToolDefinition definition) {
                return !"cmd:crm_customer_update".equals(definition.getToolCode());
            }
        };

        runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-acl", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "catalog acl test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(readTool, writeTool),
                        List.of(readDefinition, writeDefinition),
                        java.util.Set.of("crm.customer.read", "crm.customer.update"),
                        null,
                        "session-acl",
                        sink,
                        false,
                        false,
                        1,
                        null,
                        "trace-acl",
                        null),
                callbacks);

        ArgumentCaptor<LlmChatRequest> requestCaptor = ArgumentCaptor.forClass(LlmChatRequest.class);
        verify(provider).chat(requestCaptor.capture(), eq("sk-test"), eq("https://llm.test"));
        assertThat(requestCaptor.getValue().getTools())
                .extracting(LlmChatRequest.Tool::getName)
                .containsExactly("nq:crm_customer_stats");
    }

    @Test
    @DisplayName("runToolLoop denies hallucinated write calls after catalog ACL hides write tools")
    void runToolLoop_deniesHiddenWriteToolCallAfterCatalogAcl() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("summarize then delete customer").build());
        LlmChatRequest.Tool readTool = LlmChatRequest.Tool.builder()
                .name("nq:crm_customer_stats")
                .description("Customer stats")
                .inputSchema(Map.of("type", "object"))
                .build();
        LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                .name("cmd:crm_customer_delete")
                .description("Delete customer")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition readDefinition = ToolDefinition.builder()
                .toolCode("nq:crm_customer_stats")
                .toolType("dsl_query")
                .riskLevel("L0")
                .build();
        ToolDefinition writeDefinition = ToolDefinition.builder()
                .toolCode("cmd:crm_customer_delete")
                .toolType("dsl_command")
                .riskLevel("L2")
                .requiresConfirmation(true)
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("tool_use")
                        .content(List.of(LlmChatResponse.ContentBlock.builder()
                                .type("tool_use")
                                .id("tool-hidden-write")
                                .name("cmd:crm_customer_delete")
                                .input(Map.of("pid", "C-1"))
                                .build()))
                        .build())
                .thenReturn(response("Write tools are not available in this turn."));
        PolicyCallbacks callbacks = new PolicyCallbacks(null) {
            @Override
            public boolean allowToolInCatalog(ChatTurnRuntime.ChatToolLoopRound round, ToolDefinition definition) {
                return !"cmd:crm_customer_delete".equals(definition.getToolCode());
            }
        };

        TurnOutcome outcome = runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-acl-hidden-write", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "catalog acl hidden write test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(readTool, writeTool),
                        List.of(readDefinition, writeDefinition),
                        java.util.Set.of("crm.customer.read", "crm.customer.delete"),
                        null,
                        "session-acl-hidden-write",
                        sink,
                        false,
                        false,
                        2,
                        null,
                        "trace-acl-hidden-write",
                        null),
                callbacks);

        assertThat(callbacks.executeCalls).isZero();
        assertThat(callbacks.confirmationPendings).isEmpty();
        assertThat(sink.toolResults).hasSize(1);
        assertThat(sink.toolResults.get(0))
                .containsEntry("success", false)
                .containsEntry("reasonCode", "capability_ceiling_exceeded");
        assertThat(outcome).isEqualTo(new TurnOutcome.Success(
                "Write tools are not available in this turn.", Map.of()));
        verify(provider, times(2)).chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test"));
    }

    @Test
    @DisplayName("runToolLoop passes context provenance into policy and denies out-of-scope writes")
    void runToolLoop_deniesOutOfScopeWriteUsingContextProvenance() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("update current customer").build());
        LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                .name("cmd:crm_customer_update")
                .description("Update customer")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition writeDefinition = ToolDefinition.builder()
                .toolCode("cmd:crm_customer_update")
                .toolType("dsl_command")
                .riskLevel("L1")
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("tool_use")
                        .content(List.of(LlmChatResponse.ContentBlock.builder()
                                .type("tool_use")
                                .id("tool-out-of-scope")
                                .name("cmd:crm_customer_update")
                                .input(Map.of("recordPid", "C-2", "name", "Renamed"))
                                .build()))
                        .build())
                .thenReturn(response("I cannot update a record outside the current context."));
        List<AgentContextBlock> contextBlocks = List.of(new AgentContextBlock(
                "Current Record Data",
                "{}",
                new AgentContextProvenance(
                        AgentContextSource.RECORD,
                        "crm_customer/C-1",
                        "CLIENT_SNAPSHOT",
                        "PAGE_CONTEXT",
                        AgentContextSensitivity.CONFIDENTIAL,
                        List.of("C-1"),
                        1L,
                        "web",
                        true,
                        Map.of("modelCode", "crm_customer", "recordPid", "C-1"))));
        PolicyCallbacks callbacks = new PolicyCallbacks(ExecutionEnvelope.writeCatalogWithGate(), contextBlocks);

        TurnOutcome outcome = runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-context-policy", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "context policy test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(writeTool),
                        List.of(writeDefinition),
                        null,
                        null,
                        "session-context-policy",
                        sink,
                        false,
                        false,
                        2,
                        null,
                        "trace-context-policy",
                        null),
                callbacks);

        assertThat(callbacks.executeCalls).isZero();
        assertThat(sink.toolResults).hasSize(1);
        assertThat(sink.toolResults.get(0))
                .containsEntry("success", false)
                .containsEntry("reasonCode", "context_scope_violation");
        assertThat(outcome).isEqualTo(new TurnOutcome.Success(
                "I cannot update a record outside the current context.", Map.of()));
    }

    @Test
    @DisplayName("runToolLoop does not escalate a read tool just because another catalog tool is durable")
    void runToolLoop_readToolInMixedCatalogDoesNotInheritDurableRequirement() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("summarize customers").build());
        LlmChatRequest.Tool readTool = LlmChatRequest.Tool.builder()
                .name("nq:crm_customer_stats")
                .description("Customer stats")
                .inputSchema(Map.of("type", "object"))
                .build();
        LlmChatRequest.Tool externalTool = LlmChatRequest.Tool.builder()
                .name("mcp:send_email")
                .description("Send external email")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition readDefinition = ToolDefinition.builder()
                .toolCode("nq:crm_customer_stats")
                .toolType("dsl_query")
                .riskLevel("L0")
                .build();
        ToolDefinition externalDefinition = ToolDefinition.builder()
                .toolCode("mcp:send_email")
                .toolType("mcp")
                .riskLevel("L2")
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("tool_use")
                        .content(List.of(LlmChatResponse.ContentBlock.builder()
                                .type("tool_use")
                                .id("tool-read")
                                .name("nq:crm_customer_stats")
                                .input(Map.of("groupBy", "industry"))
                                .build()))
                        .build())
                .thenReturn(response("Customer stats are ready."));
        PolicyCallbacks callbacks = new PolicyCallbacks(null);

        TurnOutcome outcome = runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-mixed-catalog", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "mixed catalog policy test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(readTool, externalTool),
                        List.of(readDefinition, externalDefinition),
                        null,
                        null,
                        "session-mixed-catalog",
                        sink,
                        false,
                        false,
                        2,
                        null,
                        "trace-mixed-catalog",
                        null),
                callbacks);

        assertThat(callbacks.executeCalls).isEqualTo(1);
        assertThat(callbacks.confirmationPendings).isEmpty();
        assertThat(outcome).isEqualTo(new TurnOutcome.Success("Customer stats are ready.", Map.of()));
        verify(provider, times(2)).chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test"));
    }

    @Test
    @DisplayName("runToolLoop passes policy decision fields into pending confirmation snapshot context")
    void runToolLoop_passesPolicyDecisionFieldsIntoPendingContext() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("create draft").build());
        LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                .name("cmd:create_draft")
                .description("Create draft")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition writeDefinition = ToolDefinition.builder()
                .toolCode("cmd:create_draft")
                .toolType("dsl_command")
                .riskLevel("L2")
                .parameterSchema(Map.of("type", "object"))
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("tool_use")
                        .content(List.of(LlmChatResponse.ContentBlock.builder()
                                .type("tool_use")
                                .id("tool-write")
                                .name("cmd:create_draft")
                                .input(Map.of("productId", "P-100"))
                                .build()))
                        .build());
        List<AgentContextBlock> contextBlocks = List.of(new AgentContextBlock(
                "Current Record Data",
                "{}",
                new AgentContextProvenance(
                        AgentContextSource.RECORD,
                        "crm_customer/C-100",
                        "CLIENT_SNAPSHOT",
                        "PAGE_CONTEXT",
                        AgentContextSensitivity.CONFIDENTIAL,
                        List.of("C-100"),
                        1L,
                        "web",
                        true,
                        Map.of("modelCode", "crm_customer", "recordPid", "C-100"))));
        PolicyCallbacks callbacks = new PolicyCallbacks(ExecutionEnvelope.writeCatalogWithGate(), contextBlocks);

        TurnOutcome outcome = runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-3", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "pending policy test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(writeTool),
                        List.of(writeDefinition),
                        null,
                        null,
                        "session-3",
                        sink,
                        false,
                        false,
                        1,
                        null,
                        "trace-3",
                        null),
                callbacks);

        assertThat(outcome).isInstanceOf(TurnOutcome.PendingConfirmation.class);
        assertThat(callbacks.confirmationPendings).hasSize(1);
        ChatTurnRuntime.PendingChatTool pending = callbacks.confirmationPendings.get(0);
        assertThat(pending.toolVersion()).isEqualTo("v1");
        assertThat(pending.argsHash()).hasSize(64);
        assertThat(pending.idempotencyKey()).isEqualTo("cmd:create_draft:v1:" + pending.argsHash());
        assertThat(pending.policyDecisionReason()).isEqualTo("user_confirmation_required");
        assertThat(pending.preview()).isEqualTo("Execute cmd:create_draft with 1 argument(s).");
        assertThat(pending.expiresAt()).isAfter(Instant.now().minusSeconds(1));
        assertThat(pending.contextBlocks()).containsExactlyElementsOf(contextBlocks);
    }

    /**
     * The ceiling has to actually be in scope while the loop runs.
     *
     * <p>Without this, the authorization service can compute a flawless
     * intersection against a constraint nobody ever published, and every test
     * of that computation stays green while the production path decides
     * nothing — the failure mode where all the pieces exist and none of them
     * are connected.
     *
     * <p>So this asserts the call site rather than the helper: delete the line
     * in runToolLoop that publishes the planned ceiling and this goes red,
     * which is the only thing that makes the other tests mean anything.
     */
    @Nested
    @DisplayName("The planned ceiling is in scope while the tool loop runs")
    class CapabilityCeilingPublication {

        @AfterEach
        void clearCeiling() {
            com.auraboot.framework.agent.service.StepContext.clearCapabilityCeiling();
        }

        private String ceilingObservedDuringLoop(ExecutionEnvelope envelope) throws Exception {
            LlmProvider provider = mock(LlmProvider.class);
            java.util.concurrent.atomic.AtomicReference<String> observed =
                    new java.util.concurrent.atomic.AtomicReference<>();
            // Read it at the moment the model is called: inside the loop, after
            // planning and after tool filtering, which is exactly the window in
            // which an authorization decision gets taken.
            when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                    .thenAnswer(inv -> {
                        observed.set(com.auraboot.framework.agent.service.StepContext
                                .getCapabilityCeiling());
                        return response("done");
                    });

            List<LlmChatRequest.Message> messages = new ArrayList<>();
            messages.add(LlmChatRequest.Message.builder().role("user").content("hello").build());
            // The catalog holds a write tool in both cases on purpose. The
            // ceiling under test is the one policy resolved, not the one the
            // catalog happens to permit — a read-only catalog would produce
            // READ_ONLY whatever the envelope said, and the assertion would
            // pass without the envelope being consulted at all.
            LlmChatRequest.Tool readTool = LlmChatRequest.Tool.builder()
                    .name("nq:crm_customer_stats").description("Customer stats")
                    .inputSchema(Map.of("type", "object")).build();
            LlmChatRequest.Tool writeTool = LlmChatRequest.Tool.builder()
                    .name("cmd:crm_customer_delete").description("Delete customer")
                    .inputSchema(Map.of("type", "object")).build();
            ToolDefinition readDefinition = ToolDefinition.builder()
                    .toolCode("nq:crm_customer_stats").toolType("dsl_query").riskLevel("L0").build();
            ToolDefinition writeDefinition = ToolDefinition.builder()
                    .toolCode("cmd:crm_customer_delete").toolType("dsl_command").riskLevel("L2").build();

            com.auraboot.framework.agent.service.StepContext.clearCapabilityCeiling();
            runtime.runToolLoop(
                    new ChatTurnRuntime.ChatToolLoopSpec(
                            new TurnContext("turn-ceiling", 1L, 2L, null, null, "aurabot",
                                    null, null, null, null, java.util.Set.of(), null, null,
                                    Instant.now()),
                            "aurabot", provider, "test", "sk-test", "https://llm.test",
                            "ceiling publication test", "test-model", "system", 256,
                            messages, List.of(readTool, writeTool),
                            List.of(readDefinition, writeDefinition),
                            null, null, "session-ceiling", new RecordingSink(),
                            false, false, 1, null, "trace-ceiling", null),
                    new PolicyCallbacks(envelope));
            return observed.get();
        }

        @Test
        @DisplayName("a write-capable catalog capped read-only runs with READ_ONLY in scope")
        void readOnlyEnvelopePublishesItsCeiling() throws Exception {
            assertThat(ceilingObservedDuringLoop(ExecutionEnvelope.readOnlyCatalog()))
                    .as("the authorization record must be computable "
                            + "against the constraint the loop enforces")
                    .isEqualTo("READ_ONLY");
        }

        @Test
        @DisplayName("a write-capable turn publishes its own ceiling rather than the previous one")
        void writeCapableEnvelopePublishesItsCeiling() throws Exception {
            // The control. A publication that always wrote READ_ONLY would
            // satisfy the case above while silently refusing every real write.
            assertThat(ceilingObservedDuringLoop(ExecutionEnvelope.writeCatalogWithGate()))
                    .isEqualTo("WRITE_CAPABLE");
        }
    }

    private LlmChatResponse response(String text) {
        return LlmChatResponse.builder()
                .stopReason("end_turn")
                .content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("text")
                        .text(text)
                        .build()))
                .inputTokens(10)
                .outputTokens(5)
                .build();
    }

    private LlmChatResponse toolUseResponse() {
        return LlmChatResponse.builder()
                .stopReason("tool_use")
                .content(List.of(LlmChatResponse.ContentBlock.builder()
                        .type("tool_use")
                        .id("tool-1")
                        .name("lookup")
                        .input(Map.of("id", "A-1"))
                        .build()))
                .build();
    }

    @Test
    @DisplayName("G12: durable-required tool blocked in chat feeds a structured result back — no dead-end suspension")
    void runToolLoop_escalatedDurableToolFeedsResultInsteadOfSuspending() throws Exception {
        LlmProvider provider = mock(LlmProvider.class);
        RecordingSink sink = new RecordingSink();
        List<LlmChatRequest.Message> messages = new ArrayList<>();
        messages.add(LlmChatRequest.Message.builder().role("user").content("send the update email").build());
        LlmChatRequest.Tool externalTool = LlmChatRequest.Tool.builder()
                .name("mcp:send_email")
                .description("Send external email")
                .inputSchema(Map.of("type", "object"))
                .build();
        ToolDefinition externalDefinition = ToolDefinition.builder()
                .toolCode("mcp:send_email")
                .toolType("mcp")
                .riskLevel("L2")
                .build();
        when(provider.chat(any(LlmChatRequest.class), eq("sk-test"), eq("https://llm.test")))
                .thenReturn(LlmChatResponse.builder()
                        .stopReason("tool_use")
                        .content(List.of(LlmChatResponse.ContentBlock.builder()
                                .type("tool_use")
                                .id("tool-email")
                                .name("mcp:send_email")
                                .input(Map.of("to", "a@b.c"))
                                .build()))
                        .build())
                .thenReturn(response("I can't send that from chat; it needs a background task."));
        PolicyCallbacks callbacks = new PolicyCallbacks(null);

        TurnOutcome outcome = runtime.runToolLoop(
                new ChatTurnRuntime.ChatToolLoopSpec(
                        new TurnContext("turn-escalate-durable", 1L, 2L, null, null, "aurabot",
                                null, null, null, null, java.util.Set.of(), null, null, Instant.now()),
                        "aurabot",
                        provider,
                        "test",
                        "sk-test",
                        "https://llm.test",
                        "escalate durable test",
                        "test-model",
                        "system",
                        256,
                        messages,
                        List.of(externalTool),
                        List.of(externalDefinition),
                        null,
                        null,
                        "session-escalate-durable",
                        sink,
                        false,
                        false,
                        2,
                        null,
                        "trace-escalate-durable",
                        null),
                callbacks);

        // The durable-required tool must NOT execute in chat...
        assertThat(callbacks.executeCalls).isZero();
        // ...but the block is surfaced as a structured tool result the model can relay...
        assertThat(sink.toolResults).hasSize(1);
        assertThat(sink.toolResults.get(0))
                .containsEntry("success", false)
                .containsEntry("durableWorkflowRequired", true);
        // ...and the turn COMPLETES with the model's explanation. Before this fix it
        // suspended into an approval-pending state whose durableWorkflowRequired flag
        // had no consumer — an un-resumable dead end (this assertion was red then).
        assertThat(outcome).isEqualTo(new TurnOutcome.Success(
                "I can't send that from chat; it needs a background task.", Map.of()));
    }

    private static final class RecordingSink implements ResponseSink {
        private final List<String> textChunks = new ArrayList<>();
        private final List<String> donePayloads = new ArrayList<>();
        private final List<String> doneTraceIds = new ArrayList<>();
        private final List<String> warnings = new ArrayList<>();
        private final List<String> thinkingContents = new ArrayList<>();
        private final List<String> thinkingSignatures = new ArrayList<>();
        private final List<Map<String, Object>> toolResults = new ArrayList<>();

        @Override
        public void onTextChunk(String text) {
            textChunks.add(text);
        }

        @Override
        public void onToolStart(String toolId, String toolName, Map<String, Object> input) {
        }

        @Override
        public void onToolResult(String toolId, Map<String, Object> result, boolean success) {
            toolResults.add(result);
        }

        @Override
        public void onConfirmRequired(String toolId, String toolName, String description,
                                      Map<String, Object> input, String pendingTurnId) {
        }

        @Override
        public void onError(String message, String traceId) {
        }

        @Override
        public void onDone(String finalResponse, String traceId) {
            donePayloads.add(finalResponse);
            doneTraceIds.add(traceId);
        }

        @Override
        public void onThinking(String content, int tokens, String signature) {
            thinkingContents.add(content);
            thinkingSignatures.add(signature);
        }

        @Override
        public void onWarnings(List<String> warnings) {
            this.warnings.addAll(warnings);
        }
    }

    private static class PolicyCallbacks implements ChatTurnRuntime.ChatToolLoopCallbacks {
        private final ExecutionEnvelope envelope;
        private final List<AgentContextBlock> contextBlocks;
        private int executeCalls;
        private final List<ChatTurnRuntime.PendingChatTool> confirmationPendings = new ArrayList<>();

        private PolicyCallbacks(ExecutionEnvelope envelope) {
            this(envelope, List.of());
        }

        private PolicyCallbacks(ExecutionEnvelope envelope, List<AgentContextBlock> contextBlocks) {
            this.envelope = envelope;
            this.contextBlocks = contextBlocks;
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
            return contextBlocks;
        }

        @Override
        public Map<String, Object> executeTool(ChatTurnRuntime.ChatToolCall call) {
            executeCalls++;
            return Map.of("success", true);
        }

        @Override
        public void storeConfirmationPending(ChatTurnRuntime.PendingChatTool pending) {
            confirmationPendings.add(pending);
        }

        @Override
        public void storeApprovalPending(ChatTurnRuntime.PendingChatTool pending, Map<String, Object> result) {
        }

        @Override
        public void persistMessages(String sessionId, List<LlmChatRequest.Message> messages) {
        }

        @Override
        public TurnOutcome buildApprovalRequiredOutcome(Map<String, Object> result, String toolName,
                                                        Map<String, Object> input, ResponseSink sink) {
            return new TurnOutcome.PendingConfirmation("approval-1", "", "approval-1");
        }

        @Override
        public TurnOutcome buildHandoffOutcome(LlmChatResponse response, ResponseSink sink, Map<String, Object> input) {
            return new TurnOutcome.Success("", Map.of());
        }

        @Override
        public String buildToolDescription(String toolName, Map<String, Object> input) {
            return toolName;
        }
    }
}

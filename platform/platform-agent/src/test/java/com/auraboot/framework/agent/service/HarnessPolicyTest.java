package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.BusinessIntentFrame;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class HarnessPolicyTest {
    @Test void retryKeyIsScopedAndIndependentOfPropertyOrder() throws Exception {
        var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
        var fields = new java.util.LinkedHashMap<String, Object>();
        fields.put("z", 1);
        fields.put("a", 2);
        var key = ToolLoopService.commandKey(mapper, 1, "task", 0, "save", fields);
        assertThat(key).isEqualTo(ToolLoopService.commandKey(mapper, 1, "task", 0, "save", new java.util.TreeMap<>(fields)))
                .isNotEqualTo(ToolLoopService.commandKey(mapper, 2, "task", 0, "save", fields))
                .isNotEqualTo(ToolLoopService.commandKey(mapper, 1, "task", 1, "save", fields))
                .isNotEqualTo(ToolLoopService.commandKey(mapper, 1, "task", 0, "save", Map.of()));
    }

    @Test void onlyQualifiedReadsSkipModelPlanning() {
        var frame = BusinessIntentFrame.builder().actionability("read_only").intent("analyze").build();
        var tools = List.of(AgentToolDefinition.builder().name("get:model").toolType("dsl_query").build());
        assertThat(PlanningPolicy.direct(frame, null, tools, "analyze records").getRequiredOperation()).isEqualTo("query");
        assertThat(PlanningPolicy.direct(frame, "uncertain", tools, "analyze records")).isNull();
        assertThat(PlanningPolicy.direct(frame, null, tools, "批量预览")).isNull();
        tools.get(0).setToolType("dsl_command");
        assertThat(PlanningPolicy.direct(frame, null, tools, "analyze records")).isNull();
    }

    @Test void searchOnlyMovesWithinScopedCatalog() {
        var tools = IntStream.range(0, 20).mapToObj(i -> AgentToolDefinition.builder().name("tool" + i).build()).toList();
        var window = new RunToolWindow(tools);
        assertThat(window.visible(null)).hasSize(8);
        assertThat(window.visible("tool19")).contains(tools.getLast());
        var search = LlmChatResponse.ContentBlock.builder().id("a").type("tool_use").name("search_tools")
                .input(Map.of("query", "tool17")).build();
        assertThat(window.search(List.of(search)).getFirst().result()).contains("tool17");
        assertThat(window.visible(null)).hasSize(8).startsWith(tools.get(17));
        var next = LlmChatResponse.ContentBlock.builder().id("b").type("tool_use").name("search_tools")
                .input(Map.of("query", "tool18")).build();
        window.search(List.of(next));
        assertThat(window.visible(null)).hasSize(8).startsWith(tools.get(18), tools.get(17));
        assertThat(new RunToolWindow(tools).visible(null)).doesNotContain(tools.get(17));
        assertThat(window.search(List.of(search, search))).allMatch(r -> r.result().startsWith("Error"));
    }

    @Test void lazySkillLoadIsExplicitPagedAndCannotInvokeBusinessToolsInSameTurn() {
        var tools = IntStream.range(0, 9).mapToObj(i -> AgentToolDefinition.builder().name("read" + i).build()).toList();
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        var catalog = new RunToolWindow.Catalog(q -> tools, List.of("account"), code -> {
            calls.incrementAndGet();
            return tools;
        }, 3);
        var window = new RunToolWindow(List.of(), catalog);
        assertThat(window.expose(List.of())).extracting(t -> t.getName()).containsExactly("search_tools", "load_skill");
        var load = LlmChatResponse.ContentBlock.builder().id("a").type("tool_use").name("load_skill")
                .input(Map.of("skill", "account", "offset", 3)).build();
        var other = LlmChatResponse.ContentBlock.builder().id("b").type("tool_use").name("read4").input(Map.of()).build();
        assertThat(window.search(List.of(load, other))).allMatch(r -> r.result().startsWith("Error"));
        assertThat(calls).hasValue(0);
        assertThat(window.search(List.of(load)).getFirst().result()).contains("Next offset: 6");
        assertThat(calls).hasValue(1);
        assertThat(window.visible(null)).containsExactlyElementsOf(tools.subList(3, 6));
    }

    @Test void commandReceiptNeedsStablePidAndPersistedValues() {
        var result = CommandExecuteResult.builder().data(Map.of("id", 123)).build();
        assertThat(CommandReceipt.failure("create", result, Map.of(), null)).contains("PID");
        result.setData(Map.of("recordPid", "p1"));
        assertThat(CommandReceipt.failure("create", result, Map.of(), null)).isNull();
        var input = Map.<String,Object>of("recordPid", "p1", "score", 87);
        assertThat(CommandReceipt.failure("update", result, input, Map.of("score", 87.0))).isNull();
        assertThat(CommandReceipt.failure("update", result, input, Map.of("score", 86))).contains("score");
        result.setData(Map.of("failedCount", 1));
        assertThat(CommandReceipt.failure("custom", result, input, null)).contains("Batch");
    }
}

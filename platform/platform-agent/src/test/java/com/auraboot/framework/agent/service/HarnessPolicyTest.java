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

    @Test void directLinkGuidanceRequiresBothFieldsOnCreate() {
        var command = com.auraboot.framework.agent.provider.ToolDefinition.builder()
                .toolCode("cmd:app:create_note").toolType("dsl_command").operationKind("create")
                .description("Create note").parameterSchema(Map.of("properties", Map.of("note_related_model", Map.of())))
                .build();
        assertThat(AgentRunService.toAgentToolDefinitions(List.of(command)).getFirst().getDescription())
                .isEqualTo("Create note");
        command.setParameterSchema(Map.of("properties", Map.of("note_related_model", Map.of(), "note_related_id", Map.of())));
        assertThat(AgentRunService.toAgentToolDefinitions(List.of(command)).getFirst().getDescription())
                .contains("direct link", "note_related_model", "note_related_id");
        command.setOperationKind("delete");
        assertThat(AgentRunService.toAgentToolDefinitions(List.of(command)).getFirst().getDescription())
                .isEqualTo("Create note");
    }

    @Test void modelSeesContextAndApprovalRequirementsWithoutInternalRules() {
        var pageCommand = com.auraboot.framework.agent.provider.ToolDefinition.builder()
                .toolCode("cmd:app:add_note").toolType("dsl_command").description("Log a note").requiresConfirmation(true)
                .preconditions(List.of(Map.of("field", "sourceRecordPid", "operator", "NOT_NULL", "message", "private-rule")))
                .build();
        var approved = com.auraboot.framework.agent.provider.ToolDefinition.builder()
                .toolCode("cmd:app:send").requiresApproval(true).build();
        var create = com.auraboot.framework.agent.provider.ToolDefinition.builder()
                .toolCode("cmd:app:create_note").toolType("dsl_command").toolName("新建备注").description(" ")
                .operationKind("create").modelCode("note_common").build();
        var tools = AgentRunService.toAgentToolDefinitions(List.of(pageCommand, create, approved));
        assertThat(tools.get(1).getDescription()).isEqualTo("新建备注 (create note_common)");
        assertThat(tools.getFirst().getDescription()).contains("source record", "confirmation", "Log a note")
                .doesNotContain("private-rule", "sourceRecordPid");
        assertThat(tools.getFirst().isRequiresConfirmation()).isTrue();
        assertThat(tools.getLast().getDescription()).contains("human approval");
        assertThat(tools.getLast().isRequiresApproval()).isTrue();
        assertThat(AgentRunService.requiresSourcePage(pageCommand)).isTrue();
        assertThat(AgentRunService.requiresSourcePage(create)).isFalse();
        pageCommand.setParameterSchema(Map.of("properties", Map.of("sourceRecordPid", Map.of("type", "string"))));
        assertThat(AgentRunService.requiresSourcePage(pageCommand)).isFalse();
        assertThat(AgentRunService.toAgentToolDefinitions(List.of(pageCommand)).getFirst().getDescription())
                .doesNotContain("invoking page").contains("confirmation");
    }

    @Test void entitySearchSurfacesRecordLookupWithoutLosingLaterPagesOrExactNames() {
        var tools = new java.util.ArrayList<AgentToolDefinition>();
        IntStream.range(0, 12).forEach(i -> tools.add(AgentToolDefinition.builder().name("cmd:app:change_" + i + "_lead").build()));
        tools.add(AgentToolDefinition.builder().name("list:app_lead_common").build());
        tools.add(AgentToolDefinition.builder().name("get:app_lead_common").build());
        var window = new RunToolWindow(List.of(), new RunToolWindow.Catalog(q -> tools, List.of(), code -> List.of(), 8));
        var search = LlmChatResponse.ContentBlock.builder().type("tool_use").id("first").name("search_tools")
                .input(Map.of("query", "lead")).build();
        var page = LlmChatResponse.ContentBlock.builder().type("tool_use").id("second").name("search_tools")
                .input(Map.of("query", "lead", "offset", 8)).build();
        assertThat(window.search(List.of(search)).getFirst().result()).contains("Next offset: 8");
        assertThat(window.visible(null)).hasSize(8).extracting(AgentToolDefinition::getName)
                .startsWith("get:app_lead_common", "list:app_lead_common", "cmd:app:change_0_lead");
        assertThat(window.search(List.of(page)).getFirst().result())
                .contains("cmd:app:change_6_lead", "cmd:app:change_11_lead").doesNotContain("Next offset", "get:");
        var exact = LlmChatResponse.ContentBlock.builder().type("tool_use").id("exact").name("search_tools")
                .input(Map.of("query", "cmd:app:change_10_lead")).build();
        window.search(List.of(exact));
        assertThat(window.visible(null)).hasSize(8).startsWith(tools.get(10));
    }

    @Test void phraseSearchKeepsAuthorizationAndNeverDropsToAnUnfilteredCatalog() {
        var terms = new java.util.ArrayList<String>();
        var lookup = AgentToolDefinition.builder().name("get:app_lead_common").build();
        var quote = AgentToolDefinition.builder().name("cmd:app:create_quote_summary").build();
        var catalog = new RunToolWindow.Catalog(term -> {
            terms.add(term);
            return switch (term) {
                case "quote_summary" -> List.of(quote);
                case "lead" -> List.of(lookup);
                default -> List.of();
            };
        }, List.of(), ignored -> List.of(), 8);
        var window = new RunToolWindow(List.of(), catalog);
        for (var phrase : List.of("quote summary", "lead lookup", "restricted")) {
            window.search(List.of(LlmChatResponse.ContentBlock.builder().id("q").type("tool_use")
                    .name("search_tools").input(Map.of("query", phrase)).build()));
        }
        assertThat(terms).containsExactly("quote summary", "quote_summary", "lead lookup", "lead_lookup", "lead", "restricted");
        assertThat(window.visible(null)).containsExactly(lookup, quote);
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

    @Test void linkedCreateChecksBothPersistedFieldsBeforeReportingSuccess() {
        var result = CommandExecuteResult.builder().data(Map.of("recordPid", "activity")).build();
        var input = Map.<String, Object>of("item_related_id", "p1", "item_related_model", "account");
        assertThat(CommandReceipt.hasDirectLink(input)).isTrue();
        assertThat(CommandReceipt.hasDirectLink(Map.of("item_related_id", "p1"))).isFalse();
        assertThat(CommandReceipt.failure("create", result, input, null)).contains("Unverified direct link");
        assertThat(CommandReceipt.failure("create", result, input,
                Map.of("item_related_id", "p2", "item_related_model", "account"))).contains("Unverified direct link");
        assertThat(CommandReceipt.failure("create", result, input,
                Map.of("item_related_id", "p1", "item_related_model", "other"))).contains("Unverified direct link");
        assertThat(CommandReceipt.failure("create", result, input, input)).isNull();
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

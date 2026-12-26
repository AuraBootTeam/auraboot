package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Per-run view over the already authorized catalog. Search cannot add authority. */
final class RunToolWindow {
    private static final String SEARCH = "search_tools";
    private final List<AgentToolDefinition> scope;
    private final boolean progressive;
    private List<AgentToolDefinition> visible;

    RunToolWindow(List<AgentToolDefinition> scope) {
        this.scope = scope;
        progressive = scope.size() > 12 && scope.stream().noneMatch(t -> SEARCH.equals(t.getName()));
        visible = progressive ? scope.stream().limit(8).toList() : scope;
    }

    List<AgentToolDefinition> visible(String planned) {
        if (!progressive || planned == null || visible.stream().anyMatch(t -> planned.equals(t.getName()))) return visible;
        var selected = new ArrayList<>(visible);
        scope.stream().filter(t -> planned.equals(t.getName())).findFirst().ifPresent(selected::add);
        return selected;
    }

    List<LlmChatRequest.Tool> expose(List<LlmChatRequest.Tool> tools) {
        if (!progressive) return tools;
        var result = new ArrayList<>(tools);
        result.add(LlmChatRequest.Tool.builder().name(SEARCH)
                .description("Find authorized tools or skills by name or description. Call alone. Matches become callable next turn.")
                .inputSchema(Map.of("type", "object", "properties", Map.of("query", Map.of("type", "string")),
                        "required", List.of("query"))).build());
        return result;
    }

    boolean isSearch(String name) {
        return progressive && SEARCH.equals(name);
    }

    List<StepLoopService.ToolResult> search(List<LlmChatResponse.ContentBlock> batch) {
        if (batch.stream().noneMatch(b -> isSearch(b.getName()))) return null;
        if (batch.size() != 1) {
            return batch.stream().map(b -> new StepLoopService.ToolResult(b.getId(), b.getName(),
                    "Error: call search_tools alone. No tools executed.")).toList();
        }
        var block = batch.get(0);
        String query = block.getInput().get("query") instanceof String q ? q.trim().toLowerCase(Locale.ROOT) : "";
        var matches = scope.stream().filter(t -> !query.isEmpty() &&
                (t.getName() + " " + t.getDescription() + " " + t.getSourceCode()).toLowerCase(Locale.ROOT).contains(query))
                .sorted(java.util.Comparator.comparing(t -> !t.getName().equalsIgnoreCase(query))).limit(8).toList();
        if (!matches.isEmpty()) visible = matches;
        return List.of(new StepLoopService.ToolResult(block.getId(), SEARCH,
                "Available matches: " + matches.stream().map(AgentToolDefinition::getName).toList()));
    }
}

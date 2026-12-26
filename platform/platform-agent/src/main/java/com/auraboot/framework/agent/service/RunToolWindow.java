package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import java.util.*;
import java.util.function.Function;
import java.util.stream.Stream;

/** Per-run view. Discovery can only narrow the actor-scoped catalog supplied by the runtime. */
final class RunToolWindow {
    private static final String SEARCH = "search_tools";
    private static final String LOAD = "load_skill";

    record Catalog(Function<String, List<AgentToolDefinition>> search, List<String> skills,
                   Function<String, List<AgentToolDefinition>> load, int limit) {}

    private final List<AgentToolDefinition> scope;
    private final boolean progressive;
    private final Catalog catalog;
    private final int limit;
    private List<AgentToolDefinition> visible;

    RunToolWindow(List<AgentToolDefinition> scope) {
        this(scope, null);
    }

    RunToolWindow(List<AgentToolDefinition> scope, Catalog catalog) {
        this.scope = scope;
        this.catalog = catalog;
        limit = catalog == null ? 8 : Math.min(8, Math.max(1, catalog.limit()));
        progressive = (catalog != null || scope.size() > 12) && scope.stream().noneMatch(t -> reserved(t.getName()));
        visible = progressive ? scope.stream().limit(limit).toList() : scope;
    }

    private static boolean reserved(String name) {
        return SEARCH.equals(name) || LOAD.equals(name);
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
                .description("Find authorized tools by name, model or shared keyword (e.g. crm). Call alone. "
                        + "Matches become callable next turn. Use offset for later pages.")
                .inputSchema(Map.of("type", "object", "properties", Map.of(
                        "query", Map.of("type", "string", "minLength", 1, "maxLength", 160),
                        "offset", Map.of("type", "integer", "minimum", 0)), "required", List.of("query"))).build());
        if (catalog != null && !catalog.skills().isEmpty()) {
            result.add(LlmChatRequest.Tool.builder().name(LOAD)
                    .description("Load authorized tools of a bound skill by exact code. Call alone before using them.")
                    .inputSchema(Map.of("type", "object", "properties", Map.of(
                            "skill", Map.of("type", "string", "enum", catalog.skills()),
                            "offset", Map.of("type", "integer", "minimum", 0)), "required", List.of("skill"))).build());
        }
        return result;
    }

    boolean isSearch(String name) {
        return progressive && (SEARCH.equals(name) || LOAD.equals(name) && catalog != null && !catalog.skills().isEmpty());
    }

    List<StepLoopService.ToolResult> search(List<LlmChatResponse.ContentBlock> batch) {
        if (batch.stream().noneMatch(b -> isSearch(b.getName()))) return null;
        if (batch.size() != 1) {
            return batch.stream().map(b -> new StepLoopService.ToolResult(b.getId(), b.getName(),
                    "Error: call discovery alone. No tools executed.")).toList();
        }
        var block = batch.getFirst();
        var input = block.getInput() == null ? Map.<String, Object>of() : block.getInput();
        boolean loading = LOAD.equals(block.getName());
        String key = loading ? "skill" : "query";
        String term = input.get(key) instanceof String q ? q.strip() : "";
        int offset = input.get("offset") instanceof Number n ? Math.max(0, n.intValue()) : 0;
        String query = term.toLowerCase(Locale.ROOT);
        var candidates = new LinkedHashMap<String, AgentToolDefinition>();
        if (!term.isEmpty() && term.length() <= 160) {
            if (loading) {
                if (catalog.skills().contains(term)) add(candidates, catalog.load().apply(term));
            } else {
                if (catalog != null) add(candidates, catalog.search().apply(query));
                if (catalog == null) add(candidates, scope.stream().filter(t -> Stream.of(t.getName(), t.getDescription(),
                                t.getSourceCode(), t.getModelCode())
                        .anyMatch(v -> v != null && v.toLowerCase(Locale.ROOT).contains(query))).toList());
            }
        }
        var matches = candidates.values().stream()
                .sorted(Comparator.comparing(t -> !t.getName().equalsIgnoreCase(query)))
                .skip(offset).limit(limit).toList();
        if (!matches.isEmpty()) {
            // Related records often require several searches before a single read batch.
            var recent = new LinkedHashMap<String, AgentToolDefinition>();
            add(recent, matches);
            add(recent, visible);
            visible = recent.values().stream().limit(limit).toList();
        }
        String answer = "Available matches: " + matches.stream().map(AgentToolDefinition::getName).toList();
        if (candidates.size() - offset > matches.size()) answer += ". Next offset: " + (offset + matches.size());
        return List.of(new StepLoopService.ToolResult(block.getId(), block.getName(), answer));
    }

    private void add(Map<String, AgentToolDefinition> target, List<AgentToolDefinition> tools) {
        for (var tool : tools) {
            if (tool.getName() != null && !reserved(tool.getName())) target.putIfAbsent(tool.getName(), tool);
        }
    }
}

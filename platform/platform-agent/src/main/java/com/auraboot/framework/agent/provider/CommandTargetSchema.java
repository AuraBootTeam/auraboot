package com.auraboot.framework.agent.provider;

import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** The executor maps recordPid to the internal command target, independently of business fields. */
public final class CommandTargetSchema {
    private CommandTargetSchema() {}

    @SuppressWarnings("unchecked")
    public static Map<String, Object> merge(Map<String, Object> schema, String modelCode,
                                            Map<String, Object> executionConfig) {
        String type = String.valueOf(executionConfig.get("type")).trim().toLowerCase(java.util.Locale.ROOT);
        boolean needsRecord = Set.of("update", "delete", "state_transition").contains(type)
                || ("custom".equals(type) && modelCode != null
                && executionConfig.get("preconditions") instanceof List<?> conditions
                && conditions.stream().anyMatch(c -> c instanceof Map<?, ?> m && m.get("field") instanceof String));
        if (!needsRecord) return schema;
        var result = new LinkedHashMap<>(schema);
        var properties = new LinkedHashMap<>((Map<String, Object>) schema.get("properties"));
        properties.putIfAbsent("recordPid", Map.of("type", "string", "pattern", "\\S",
                "description", "PID of the target record"));
        var required = new LinkedHashSet<>((List<String>) schema.getOrDefault("required", List.of()));
        required.add("recordPid");
        result.put("properties", properties);
        result.put("required", List.copyOf(required));
        return result;
    }
}

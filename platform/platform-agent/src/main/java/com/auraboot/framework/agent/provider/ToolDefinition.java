package com.auraboot.framework.agent.provider;

import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import lombok.AllArgsConstructor;

import java.util.Map;
import java.util.Set;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ToolDefinition {
    private String toolCode;
    private String toolName;
    private String description;
    private String providerCode;   // which provider owns this tool
    private String toolType;       // dsl_command, dsl_query, platform, custom, mcp
    private String sourceCode;     // underlying command/query/platform code
    private String modelCode;      // dynamic model the tool targets (null for non-model tools)
    private String operationKind;  // query, create, update, delete, transition (null when unknown)
    private String riskLevel;      // L0-L4
    private Set<String> requiredPermissions;
    private String confirmationPolicy;
    private boolean requiresApproval;
    private boolean requiresConfirmation;
    private Map<String, Object> parameterSchema; // JSON Schema for parameters
    private Object preconditions;

    boolean matches(String term) {
        return java.util.stream.Stream.of(toolCode, toolName, description, modelCode, sourceCode)
                .anyMatch(value -> value != null && value.toLowerCase(java.util.Locale.ROOT).contains(term));
    }

    public Map<String, Object> getOutputSchema() {
        if ("create".equals(operationKind)) {
            return Map.of("type", "object", "properties", Map.of("recordPid", Map.of("type", "string"),
                    "pid", Map.of("type", "string"), "record", Map.of("type", "object")));
        }
        if ("dsl_query".equals(toolType) && toolCode != null && toolCode.startsWith("get:")) {
            return Map.of("type", "object", "required", java.util.List.of("record"),
                    "properties", Map.of("record", Map.of("type", "object")));
        }
        if ("dsl_query".equals(toolType) && toolCode != null && !toolCode.startsWith("cmd:")) {
            return Map.of("type", "object", "properties", Map.of("records", Map.of("type", "array"),
                    "total", Map.of("type", "integer")));
        }
        return Map.of();
    }

    public String getSuccessCriteria() {
        return switch (operationKind == null ? "" : operationKind) {
            case "create" -> "Created record PID";
            case "update" -> "Persisted fields match input";
            case "query" -> "Record or result page, including empty pages";
            default -> "Successful execution receipt";
        };
    }

    public String getIdempotency() {
        return "dsl_query".equals(toolType) ? "read_only" : "verify_before_retry";
    }

    public String getEffects() {
        return "dsl_query".equals(toolType) ? "read" : operationKind == null ? "unknown" : operationKind;
    }
}

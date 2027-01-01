package com.auraboot.framework.plugin.dto.imports;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonAnyGetter;
import com.fasterxml.jackson.annotation.JsonAnySetter;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * DTO for importing command definitions from plugin manifest.
 * Supports extended DSL fields: type, autoSetFields, sideEffects,
 * stateTransitionRules, inputFields, fromStates, toState, stateField,
 * permissions, cascadeDelete, computedFields, postActions.
 * These DSL fields are consolidated into executionConfig for storage.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CommandDefinitionDTO {

    /**
     * Command code (unique within tenant).
     * Required.
     */
    private String code;

    /**
     * Display name.
     */
    private String displayName;

    /**
     * Localized display names.
     */
    @JsonProperty("displayName:zh-CN")
    private String displayNameZhCN;

    @JsonProperty("displayName:en")
    private String displayNameEn;

    /**
     * Command description.
     */
    private String description;

    /**
     * Primary model code this command operates on.
     * Required.
     */
    private String modelCode;

    /**
     * Input schema defining command parameters.
     */
    private Map<String, Object> inputSchema;

    /**
     * Agent command risk level: L0-L4.
     */
    @JsonProperty("cmd_risk_level")
    @JsonAlias({"cmdRiskLevel", "riskLevel"})
    private String cmdRiskLevel;

    // Declarative authoring metadata only. Never use these hints to authorize execution.
    @JsonProperty("agent_hint")
    private String agentHint;

    @JsonProperty("precondition_description")
    private String preconditionDescription;

    private Boolean idempotent;
    private Boolean reversible;

    /**
     * Target models affected by this command.
     */
    private List<String> targetModels;

    /**
     * Execution configuration (structured form).
     */
    private ExecutionConfig executionConfig;

    /**
     * Binding rules for this command.
     */
    private List<BindingRuleDTO> bindingRules;

    /**
     * Extension properties.
     */
    private Map<String, Object> extension;

    /**
     * Captures unknown JSON fields for validation warnings.
     */
    @JsonIgnore
    private Map<String, Object> unknownFields;

    @JsonAnySetter
    public void setUnknownField(String key, Object value) {
        if (unknownFields == null) {
            unknownFields = new HashMap<>();
        }
        unknownFields.put(key, value);
    }

    // ==================== DSL Extended Fields ====================

    /**
     * Command type: CREATE, UPDATE, DELETE, STATE_TRANSITION.
     * Accepts "actionType" as an alias for backward compatibility with legacy plugin JSON format.
     */
    @JsonAlias("actionType")
    private String type;

    /** true selects the form CRUD default; false keeps an auxiliary command explicit-only. */
    private Boolean crudDefault;

    /**
     * Plugin command handler code.
     * Allows a business command such as "pr:submit_purchase_order" to invoke
     * a reusable handler such as "pr:start_approval_flow".
     */
    private String handler;

    /**
     * Parameters passed to the plugin handler through CommandContext.settings().
     */
    private Map<String, Object> handlerParams;

    /**
     * Auto-set fields on execution.
     * Map of fieldCode → {strategy: AUTO_GENERATE|CURRENT_USER|CURRENT_DATETIME|FIXED_VALUE, value?: ...}
     */
    private Map<String, Map<String, Object>> autoSetFields;

    /**
     * Side effects executed after the main operation.
     */
    private List<SideEffectConfig> sideEffects;

    /**
     * Conditional state transition rules (multi-branch).
     */
    private List<StateTransitionRuleConfig> stateTransitionRules;

    /**
     * Input field codes accepted by this command.
     */
    private List<String> inputFields;

    /**
     * Valid source states for state transitions.
     */
    private List<String> fromStates;

    /**
     * Target state for simple (non-branching) state transitions.
     */
    private String toState;

    /**
     * State field name for state transitions.
     */
    private String stateField;

    /**
     * Required permission codes.
     */
    private List<String> permissions;

    /**
     * Cascade delete configuration for child models.
     */
    private List<CascadeDeleteConfig> cascadeDelete;

    /**
     * Computed fields using SpEL expressions.
     * Map of fieldCode → SpEL expression string.
     */
    private Map<String, String> computedFields;

    /**
     * Post-actions executed after main operation (e.g., CREATE_CHILDREN).
     */
    private List<Map<String, Object>> postActions;

    /**
     * Validation rules.
     */
    private ValidationConfig validation;

    /**
     * Preconditions that must be satisfied.
     */
    private List<Map<String, Object>> preconditions;

    /**
     * Pre-flight actions executed inside the guarded-phase block before any
     * state transition / field map / DB write. Currently supports type
     * {@code "bpm:run-rule"} (Drools validation). See PreActionsPhase.
     */
    private List<Map<String, Object>> preActions;

    /**
     * Declarative BPM trigger: auto-start an approval process when this command executes.
     * Example: {"processKey": "so_approval", "titleTemplate": "SO Approval: ${payload.sl_so_code}"}
     */
    private Map<String, Object> bpmTrigger;

    /**
     * Optional distributed-lock key template for serializing concurrent executions
     * of this command (e.g. {@code "so:${payload.sl_so_code}"}). Consumed at runtime
     * by LoadPhase / CommandExecutorImpl via {@code config.get("concurrencyKey")}.
     * DR-20260715-A-006: previously absent from the DTO, so a plugin that declared it
     * fell into {@code unknownFields} and never reached the consolidated config —
     * the author believed they had a lock that did not exist.
     */
    private String concurrencyKey;

    /**
     * Lock acquisition timeout in milliseconds for {@link #concurrencyKey} (default
     * 5000 at runtime). Consumed via {@code config.get("lockTimeoutMs")}. See A-006.
     */
    private Long lockTimeoutMs;

    /**
     * Validate command definition has required fields.
     */
    public boolean isValid() {
        return code != null && !code.isBlank()
                && modelCode != null && !modelCode.isBlank();
    }

    /**
     * Get effective display name.
     */
    public String getEffectiveDisplayName() {
        if (displayNameZhCN != null && !displayNameZhCN.isBlank()) {
            return displayNameZhCN;
        }
        if (displayNameEn != null && !displayNameEn.isBlank()) {
            return displayNameEn;
        }
        return displayName != null ? displayName : code;
    }

    /** Preserves declared name translations without mutating the imported extension. */
    @JsonIgnore
    public Map<String, Object> getEffectiveExtension() {
        Map<String, Object> result = new HashMap<>();
        if (extension != null) result.putAll(extension);
        com.auraboot.framework.meta.dto.CommandDescriptionLocalization.from(result.get("localizedDescriptions"));
        Map<String, String> names = new HashMap<>(
                com.auraboot.framework.meta.dto.CommandDescriptionLocalization.displayNamesFrom(result.get("localizedDisplayNames")));
        if (displayNameZhCN != null && !displayNameZhCN.isBlank()) names.put("zh-CN", displayNameZhCN);
        if (displayNameEn != null && !displayNameEn.isBlank()) names.put("en-US", displayNameEn);
        if (!names.isEmpty()) result.put("localizedDisplayNames", Map.copyOf(names));
        return result;
    }

    /**
     * Build a consolidated executionConfig map from DSL fields.
     * This merges the structured ExecutionConfig with DSL extended fields
     * into a single map for storage in the executionConfig JSON column.
     */
    @JsonIgnore
    public Map<String, Object> getConsolidatedExecutionConfig() {
        Map<String, Object> config = new HashMap<>();

        // Merge structured ExecutionConfig fields
        if (executionConfig != null) {
            if (executionConfig.executionMode != null) config.put("executionMode", executionConfig.executionMode);
            if (executionConfig.handler != null) config.put("handler", executionConfig.handler);
            if (executionConfig.timeout != null) config.put("timeout", executionConfig.timeout);
            if (executionConfig.retryPolicy != null) config.put("retryPolicy", executionConfig.retryPolicy);
            if (executionConfig.requireIdempotencyKey != null) config.put("requireIdempotencyKey", executionConfig.requireIdempotencyKey);
            if (executionConfig.cacheResult != null) config.put("cacheResult", executionConfig.cacheResult);
            if (executionConfig.processKey != null) config.put("processKey", executionConfig.processKey);
            if (executionConfig.options != null) config.put("options", executionConfig.options);
        }

        // Merge DSL extended fields
        if (type != null) config.put("type", type);
        if (crudDefault != null) config.put("crudDefault", crudDefault);
        if (handler != null) config.put("handler", handler);
        if (handlerParams != null) config.put("handlerParams", handlerParams);
        if (autoSetFields != null) config.put("autoSetFields", autoSetFields);
        if (sideEffects != null) config.put("sideEffects", sideEffects);
        if (stateTransitionRules != null) config.put("stateTransitionRules", stateTransitionRules);
        if (inputFields != null) config.put("inputFields", inputFields);
        if (fromStates != null) config.put("fromStates", fromStates);
        if (toState != null) config.put("toState", toState);
        if (stateField != null) config.put("stateField", stateField);
        if (permissions != null) config.put("permissions", permissions);
        if (cascadeDelete != null) config.put("cascadeDelete", cascadeDelete);
        if (computedFields != null) config.put("computedFields", computedFields);
        if (postActions != null) config.put("postActions", postActions);
        if (validation != null) config.put("validation", validation);
        if (preconditions != null) config.put("preconditions", preconditions);
        if (preActions != null) config.put("preActions", preActions);
        if (bpmTrigger != null) config.put("bpmTrigger", bpmTrigger);
        if (concurrencyKey != null) config.put("concurrencyKey", concurrencyKey);
        if (lockTimeoutMs != null) config.put("lockTimeoutMs", lockTimeoutMs);

        return config.isEmpty() ? null : config;
    }

    // ==================== Nested Config Classes ====================

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ExecutionConfig {
        private String executionMode;
        private String handler;
        private Long timeout;
        private Map<String, Object> retryPolicy;
        private Boolean requireIdempotencyKey;
        @com.fasterxml.jackson.databind.annotation.JsonDeserialize(using = CacheResultDeserializer.class)
        private Boolean cacheResult;

        public static class CacheResultDeserializer extends com.fasterxml.jackson.databind.JsonDeserializer<Boolean> {
            @Override
            public Boolean deserialize(com.fasterxml.jackson.core.JsonParser parser,
                    com.fasterxml.jackson.databind.DeserializationContext context) throws java.io.IOException {
                if (parser.currentToken() == com.fasterxml.jackson.core.JsonToken.VALUE_TRUE) return true;
                if (parser.currentToken() == com.fasterxml.jackson.core.JsonToken.VALUE_FALSE) return false;
                throw com.fasterxml.jackson.databind.JsonMappingException.from(parser, "cacheResult must be a boolean");
            }

            @Override
            public Boolean getAbsentValue(com.fasterxml.jackson.databind.DeserializationContext context) {
                return null;
            }

            @Override
            public Boolean getNullValue(com.fasterxml.jackson.databind.DeserializationContext context)
                    throws com.fasterxml.jackson.databind.JsonMappingException {
                throw com.fasterxml.jackson.databind.JsonMappingException.from(context.getParser(), "cacheResult must be a boolean");
            }
        }
        private String processKey;
        private Map<String, Object> options;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class SideEffectConfig {
        private String condition;
        private String action;
        private String targetModel;
        private String targetIdField;
        private Map<String, Object> fieldMapping;
        private List<Map<String, Object>> actions;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class StateTransitionRuleConfig {
        @Deprecated // Use 'guard' instead. Kept for backward compatibility with legacy plugin JSON.
        private String condition;
        private String guard;
        private String toState;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class CascadeDeleteConfig {
        private String childModel;
        private String parentField;
        private List<CascadeDeleteConfig> cascadeDelete;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class PostActionConfig {
        private String type;
        private String action; // Alias for 'type', kept for consistency with SideEffectConfig
        private String targetModel;
        private String childModel;
        private String parentField;
        private Map<String, Object> fieldMapping;
        private List<Map<String, Object>> records;
        private Integer count;
        private String condition;
    }

    @Data
    @Builder
    @NoArgsConstructor
    @AllArgsConstructor
    public static class ValidationConfig {
        private List<Map<String, Object>> rules;
    }
}

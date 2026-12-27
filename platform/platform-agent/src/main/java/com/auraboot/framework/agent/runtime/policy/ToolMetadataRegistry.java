package com.auraboot.framework.agent.runtime.policy;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;

@Component
public class ToolMetadataRegistry {

    private static final ObjectMapper OBJECT_MAPPER = new ObjectMapper()
            .configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true);

    public ToolMetadata from(ToolDefinition definition, ToolMetadataTrustLevel trustLevel) {
        if (definition == null) {
            throw new IllegalArgumentException("Tool definition is required");
        }
        String toolName = firstNonBlank(definition.getToolCode(), definition.getToolName(), definition.getSourceCode());
        ToolEffectType effectType = inferEffectType(toolName, definition.getToolType(), definition.getSourceCode());
        ToolMetadataTrustLevel effectiveTrust = trustLevel != null ? trustLevel : ToolMetadataTrustLevel.INFERRED;
        boolean external = effectType == ToolEffectType.EXTERNAL_ACTION;
        ApprovalRequirement approval = inferApprovalRequirement(
                effectType,
                effectiveTrust,
                definition.isRequiresApproval(),
                definition.isRequiresConfirmation(),
                definition.getRiskLevel());
        DurabilityRequirement durability = inferDurabilityRequirement(effectType, effectiveTrust);

        return ToolMetadata.builder()
                .toolName(toolName)
                .toolVersion("v1")
                .effectType(effectType)
                .riskLevel(normalizeRisk(definition.getRiskLevel()))
                .requiredPermissions(definition.getRequiredPermissions())
                .supportsPreview(definition.isRequiresConfirmation() || approval == ApprovalRequirement.USER_CONFIRMATION)
                .supportsIdempotency(false)
                .externalSideEffect(external)
                .approvalRequirement(approval)
                .durabilityRequirement(durability)
                .metadataTrustLevel(effectiveTrust)
                .policyVersion(RiskScale.VERSION)
                .schemaHash(hash(definition.getParameterSchema()))
                .build();
    }

    public ToolMetadata from(AgentToolDefinition definition, ToolMetadataTrustLevel trustLevel) {
        if (definition == null) {
            throw new IllegalArgumentException("Agent tool definition is required");
        }
        ToolEffectType effectType = inferEffectType(definition.getName(), definition.getToolType(), definition.getSourceCode());
        ToolMetadataTrustLevel effectiveTrust = trustLevel != null ? trustLevel : ToolMetadataTrustLevel.INFERRED;
        boolean external = effectType == ToolEffectType.EXTERNAL_ACTION;
        ApprovalRequirement approval = inferApprovalRequirement(
                effectType,
                effectiveTrust,
                definition.isRequiresApproval(),
                definition.isRequiresConfirmation(),
                definition.getRiskLevel());
        DurabilityRequirement durability = inferDurabilityRequirement(effectType, effectiveTrust);

        return ToolMetadata.builder()
                .toolName(definition.getName())
                .toolVersion("v1")
                .effectType(effectType)
                .riskLevel(normalizeRisk(definition.getRiskLevel()))
                .requiredPermissions(definition.getRequiredPermissions())
                .supportsPreview(definition.isRequiresConfirmation() || approval == ApprovalRequirement.USER_CONFIRMATION)
                .supportsIdempotency(false)
                .externalSideEffect(external)
                .approvalRequirement(approval)
                .durabilityRequirement(durability)
                .metadataTrustLevel(effectiveTrust)
                .policyVersion(RiskScale.VERSION)
                .schemaHash(hash(definition.getInputSchema()))
                .build();
    }

    private ToolEffectType inferEffectType(String toolName, String toolType, String sourceCode) {
        String name = lower(toolName);
        String type = lower(toolType);
        // This platform primitive only returns proposed fields. Business writes
        // remain behind the form's ordinary, user-initiated command submission.
        if ("platform".equals(type) && ("platform_fill_form".equals(name)
                || "platform.fill_form".equals(name))) {
            return ToolEffectType.NONE;
        }
        if ("llm_native".equals(type)) {
            return ToolEffectType.NONE;
        }
        // Authoritative mutation/external types must win over read-like names.
        if ("mcp".equals(type) || "api_call".equals(type)) return ToolEffectType.EXTERNAL_ACTION;
        if ("dsl_command".equals(type) || "aurabot_skill".equals(type)) return ToolEffectType.INTERNAL_WRITE;
        if ("dsl_query".equals(type)) return ToolEffectType.INTERNAL_READ;
        if ("platform".equals(type)) {
            if ("platform_execute_sql".equals(name) || "platform.execute_sql".equals(name)
                    || "platform_filter_set".equals(name) || "platform.filter_set".equals(name)
                    || "platform_related_records".equals(name) || "platform.related_records".equals(name)
                    || "platform_resolve_reference".equals(name) || "platform.resolve_reference".equals(name)) {
                return ToolEffectType.INTERNAL_READ;
            }
            return ToolEffectType.INTERNAL_WRITE;
        }
        if (startsWithAny(name, "mcp:", "mcp_", "api:", "api_")) return ToolEffectType.EXTERNAL_ACTION;
        // Built-in routing retains its canonical provider code after wire-name sanitization.
        // The wire name alone cannot turn a command or an unknown built-in into a query.
        if ("built_in".equals(type)) {
            String source = lower(sourceCode);
            if (startsWithAny(source, "mcp:", "api:")) return ToolEffectType.EXTERNAL_ACTION;
            if (startsWithAny(source, "nq:", "list:", "get:")) return ToolEffectType.INTERNAL_READ;
        }
        if (type.isBlank() && startsWithAny(name, "nq:", "nq_", "list:", "list_", "get:", "get_")) {
            return ToolEffectType.INTERNAL_READ;
        }
        return ToolEffectType.INTERNAL_WRITE;
    }

    private ApprovalRequirement inferApprovalRequirement(ToolEffectType effectType,
                                                         ToolMetadataTrustLevel trustLevel,
                                                         boolean requiresApproval,
                                                         boolean requiresConfirmation,
                                                         String riskLevel) {
        if (requiresApproval || highRisk(riskLevel)) {
            return ApprovalRequirement.HUMAN_APPROVAL;
        }
        if (effectType == ToolEffectType.EXTERNAL_ACTION && !trustedExecutableMetadata(trustLevel)) {
            return ApprovalRequirement.HUMAN_APPROVAL;
        }
        if (requiresConfirmation || effectType == ToolEffectType.INTERNAL_WRITE) {
            return ApprovalRequirement.USER_CONFIRMATION;
        }
        return ApprovalRequirement.NONE;
    }

    private DurabilityRequirement inferDurabilityRequirement(ToolEffectType effectType,
                                                             ToolMetadataTrustLevel trustLevel) {
        if (effectType == ToolEffectType.EXTERNAL_ACTION) {
            return DurabilityRequirement.REQUIRED;
        }
        if (!trustedExecutableMetadata(trustLevel)) {
            return DurabilityRequirement.ALLOWED;
        }
        return DurabilityRequirement.NONE;
    }

    private boolean trustedExecutableMetadata(ToolMetadataTrustLevel trustLevel) {
        return trustLevel == ToolMetadataTrustLevel.VERIFIED || trustLevel == ToolMetadataTrustLevel.ADMIN_APPROVED;
    }

    private boolean highRisk(String riskLevel) {
        return RiskScale.parseOrDefault(riskLevel, RiskScale.L0).requiresHumanApproval();
    }

    private String normalizeRisk(String riskLevel) {
        return RiskScale.parseOrDefault(riskLevel, RiskScale.L0).code();
    }

    private boolean startsWithAny(String value, String... prefixes) {
        if (value == null) {
            return false;
        }
        for (String prefix : prefixes) {
            if (value.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    private String lower(String value) {
        return value == null ? "" : value.trim().toLowerCase(Locale.ROOT);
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

    private String hash(Map<String, Object> schema) {
        if (schema == null || schema.isEmpty()) {
            return null;
        }
        try {
            byte[] bytes = OBJECT_MAPPER.writeValueAsBytes(schema);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(bytes));
        } catch (Exception e) {
            return null;
        }
    }
}

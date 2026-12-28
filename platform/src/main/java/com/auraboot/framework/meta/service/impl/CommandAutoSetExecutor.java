package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.TenantClock;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.MetaModelService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;

/**
 * Handles AUTO_SET phase of the command execution pipeline.
 * Injects auto-generated values (codes, timestamps, user IDs) into payload.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class CommandAutoSetExecutor {

    private final DynamicDataMapper dynamicDataMapper;
    private final MetaModelService metaModelService;
    private final TenantClock tenantClock;
    private final com.auraboot.framework.user.mapper.UserMapper userMapper;
    private final CommandSpelEvaluator spelEvaluator;
    private final CommandCodeCounter counter;

    @SuppressWarnings("unchecked")
    public void executeAutoSetPhase(Map<String, Object> execConfig, Map<String, Object> payload,
                              Long tenantId, Long userId, CommandDefinition command) {
        if (execConfig == null || !execConfig.containsKey("autoSetFields")) {
            return;
        }

        Map<String, Object> autoSetFields = (Map<String, Object>) execConfig.get("autoSetFields");
        if (autoSetFields == null || autoSetFields.isEmpty()) {
            return;
        }

        for (Map.Entry<String, Object> entry : autoSetFields.entrySet()) {
            String fieldCode = entry.getKey();
            Map<String, Object> config = (Map<String, Object>) entry.getValue();
            String strategy = (String) config.get("strategy");

            // Some business timestamps are defaults, not system-owned audit fields.
            // `preserveInput` lets their command DSL keep an explicit user/API value while
            // still filling the field for callers that omit it. Blank strings are treated
            // as missing so the generated default remains useful.
            Object suppliedValue = payload.get(fieldCode);
            if (Boolean.TRUE.equals(config.get("preserveInput"))
                    && suppliedValue != null
                    && (!(suppliedValue instanceof String text) || !text.isBlank())) {
                log.debug("AUTO_SET: preserving payload value for {}", fieldCode);
                continue;
            }

            // default_value only fills when payload omits the field — payload-provided value wins.
            // Distinct from fixed_value which always overrides (used for audit/system-managed fields).
            if ("default_value".equals(strategy) && payload.containsKey(fieldCode) && payload.get(fieldCode) != null) {
                log.debug("AUTO_SET: skipping default_value for {} (payload already provides value)", fieldCode);
                continue;
            }

            Object value = switch (strategy) {
                case "auto_generate" -> generateAutoCode(command.getModelCode(), fieldCode, config);
                case "current_user" -> userId != null ? String.valueOf(userId) : null;
                case "current_user_pid" -> MetaContext.getCurrentUserPid();
                case "current_username" -> resolveCurrentUserDisplayName();
                case "current_date" -> tenantClock.businessDate(MetaContext.getCurrentTenantId());
                case "current_datetime" -> Instant.now();
                case "fixed_value", "default_value" -> config.get("value");
                case "copy_field" -> payload.get(config.get("sourceField"));
                // DR-20260715-A-002: these were declared in DslRegistry.AutoSetStrategy but had no
                // runtime branch — configuring one imported with only a warning, then the field
                // silently stayed empty (author thought it was set). SEQUENCE / FIELD_MAP were
                // removed from the registry instead (auto_generate / copy_field cover them).
                case "current_tenant" -> tenantId != null ? String.valueOf(tenantId) : null;
                case "uuid" -> java.util.UUID.randomUUID().toString();
                case "expression" -> {
                    Object expr = config.get("expression");
                    if (expr == null) {
                        yield null;
                    }
                    yield spelEvaluator.evaluate(String.valueOf(expr), spelEvaluator.buildSpelContext(payload));
                }
                default -> {
                    log.warn("Unknown autoSet strategy '{}' for field '{}'", strategy, fieldCode);
                    yield null;
                }
            };

            if (value != null) {
                payload.put(fieldCode, value);
                log.debug("AUTO_SET: {} = {} (strategy={})", fieldCode, value, strategy);
            }
        }
    }

    /**
     * Generate auto-incrementing code like ISS-20260210-001.
     * Uses date prefix + sequence from existing records.
     */
    private String generateAutoCode(String modelCode, String fieldCode, Map<String, Object> config) {
        // A failed allocation must abort the command, never switch numbering schemes.
        if (Boolean.TRUE.equals(config.get("atomicSequence"))) {
            return generateRequiredAutoCode(modelCode, fieldCode, config);
        }
        try {
            return generateRequiredAutoCode(modelCode, fieldCode, config);
        } catch (Exception e) {
            log.warn("Failed to generate auto code for {}.{}, using UUID fallback: {}",
                    modelCode, fieldCode, e.getMessage());
            return UniqueIdGenerator.generate();
        }
    }

    /** Shared strict path for business handlers; an unavailable sequence must never become an opaque fallback ID. */
    public String generateRequiredAutoCode(String modelCode, String fieldCode, Map<String,Object> config) {
        Long currentTenant=MetaContext.getCurrentTenantId();
        if(currentTenant==null || currentTenant<=0) throw new SecurityException("AUTO_CODE_TENANT_REQUIRED");
        // Security: validate fieldCode and tableName to prevent SQL injection
        Long tenantId = MetaContext.getCurrentTenantId();
        CommandExecutorUtils.validateSqlIdentifier(fieldCode, "autoCode fieldCode");
        String tableName = metaModelService.getTableName(modelCode);
        CommandExecutorUtils.validateSqlIdentifier(tableName, "autoCode tableName");
        String datePrefix = tenantClock.businessDate(MetaContext.getCurrentTenantId())
                .format(DateTimeFormatter.ofPattern("yyyyMMdd"));

        // Determine code prefix: prefer pattern config, fallback to field-name derivation
        String codePrefix = extractPrefixFromPattern(config);
        if (codePrefix == null) {
            codePrefix = deriveCodePrefix(fieldCode);
        }
        String fullPrefix = codePrefix + "-" + datePrefix + "-";

        // Use MAX to get the highest existing sequence number. Only pure-numeric
        // suffixes may enter the CAST: fallback or imported values sharing the
        // prefix would otherwise abort the MAX(...) query — and with it the
        // caller's transaction — and brick every subsequent create in the tenant.
        String seqExpr = "SUBSTRING(" + fieldCode + " FROM " + (fullPrefix.length() + 1) + ")";
        String sql = "SELECT MAX(CAST(" + seqExpr + " AS INTEGER)) as max_seq FROM " + tableName
                + " WHERE tenant_id = #{params.tenantId} AND " + fieldCode + " LIKE #{params.prefix}"
                + " AND " + seqExpr + " ~ '^[0-9]+$'";
        Map<String, Object> params = Map.of("tenantId", tenantId, "prefix", fullPrefix + "%");
        List<Map<String, Object>> result = dynamicDataMapper.selectByQuery(sql, params);
        long nextSeq = 1;
        if (result != null && !result.isEmpty() && result.get(0) != null) {
            Map<String, Object> row = result.get(0);
            Object maxSeq = row.get("max_seq");
            if (maxSeq == null) maxSeq = row.get("MAX_SEQ");
            if (maxSeq == null) maxSeq = row.get("maxSeq");
            if (maxSeq instanceof Number) {
                nextSeq = ((Number) maxSeq).longValue() + 1;
            }
        }

        if (Boolean.TRUE.equals(config.get("atomicSequence"))) {
            // Concurrent creators can observe the same maximum. Reserve a distinct value
            // outside its snapshot, keeping imported numbers as a lower bound.
            nextSeq = counter.reserve(tableName, fieldCode, fullPrefix, nextSeq);
        }
        return fullPrefix + String.format("%03d", nextSeq);
    }

    private String extractPrefixFromPattern(Map<String, Object> config) {
        if (config == null) return null;
        Object patternObj = config.get("pattern");
        if (!(patternObj instanceof String pattern) || pattern.isEmpty()) return null;
        // Pattern format: "PREFIX-{yyyyMMdd}-{seq}" — extract text before first '{'
        int braceIndex = pattern.indexOf('{');
        if (braceIndex <= 0) return null;
        String prefix = pattern.substring(0, braceIndex);
        // Remove trailing separator (-, _, etc.)
        return prefix.replaceAll("[-_]+$", "");
    }

    private String deriveCodePrefix(String fieldCode) {
        if (fieldCode.contains("issue")) return "iss";
        if (fieldCode.contains("rect")) return "rct";
        if (fieldCode.contains("insp")) return "ins";
        if (fieldCode.contains("report")) return "rpt";
        if (fieldCode.contains("plan")) return "pln";
        if (fieldCode.contains("project")) return "prj";
        // Fallback: use first 3 chars of the part after last underscore
        String[] parts = fieldCode.split("_");
        String lastPart = parts[parts.length - 1];
        return lastPart.substring(0, Math.min(3, lastPart.length())).toUpperCase();
    }

    /**
     * The display name of whoever is acting — a person's name, which is what a field called
     * "reviewed by" or "owner" is for.
     *
     * <p>{@code MetaContext.getCurrentUsername()} does not give you that. It carries whatever
     * identifier the request authenticated with, and for a JWT-authenticated call that is the
     * user's pid: every field ever filled by this strategy has been showing a 26-character ULID
     * to a human. The strategy is called current_<b>username</b>; it should behave like one.
     *
     * <p>Falls back to the pid when the user cannot be resolved — an unresolvable actor is better
     * recorded opaquely than not at all.
     */
    private String resolveCurrentUserDisplayName() {
        String principal = MetaContext.getCurrentUsername();
        String pid = MetaContext.getCurrentUserPid();
        String lookup = pid != null ? pid : principal;
        if (lookup == null) {
            return null;
        }
        try {
            com.auraboot.framework.user.dao.entity.User user = userMapper.selectOne(
                    new com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper<
                            com.auraboot.framework.user.dao.entity.User>()
                            .eq(com.auraboot.framework.user.dao.entity.User::getPid, lookup)
                            .last("LIMIT 1"));
            if (user != null) {
                if (user.getNickName() != null && !user.getNickName().isBlank()) {
                    return user.getNickName();
                }
                if (user.getUserName() != null && !user.getUserName().isBlank()) {
                    return user.getUserName();
                }
            }
        } catch (org.springframework.dao.DataAccessException e) {
            log.warn("AUTO_SET: could not resolve a display name for {} — falling back to the identifier",
                    lookup);
        }
        return lookup;
    }
}

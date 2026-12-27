package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.entity.FieldMaskConfig;
import com.auraboot.framework.meta.mapper.FieldMaskConfigMapper;
import com.auraboot.framework.meta.service.FieldMaskService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.stream.Collectors;

/**
 * Implementation of FieldMaskService.
 * Provides configurable field-level data masking with per-tenant caching.
 *
 * @since 5.2.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class FieldMaskServiceImpl implements FieldMaskService {
    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.permission.service.RuntimeAccessReads runtimeAccess;


    private final FieldMaskConfigMapper maskConfigMapper;
    private final RoleMapper roleMapper;
    private final UserPermissionService userPermissionService;
    private final FieldMaskConfigCacheService configCacheService;

    // ==================== Configuration CRUD ====================

    @Override
    public List<FieldMaskConfig> listConfigs(String modelCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return maskConfigMapper.findAllByModelCode(tenantId, modelCode);
    }

    @Override
    public List<FieldMaskConfig> getEnabledConfigs(String modelCode) {
        // An older MVCC snapshot must never refill the shared cache after a policy change.
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            if (runtimeAccess == null || modelCode == null) return loadEnabledConfigs(modelCode);
            return runtimeAccess.read(MetaContext.getCurrentTenantId(), List.of("mask", modelCode),
                    () -> loadEnabledConfigs(modelCode)).stream().map(source -> {
                var copy = new FieldMaskConfig();
                org.springframework.beans.BeanUtils.copyProperties(source, copy);
                return copy;
            }).toList();
        }
        return configCacheService.getEnabledConfigs(modelCode, () -> loadEnabledConfigs(modelCode));
    }

    private List<FieldMaskConfig> loadEnabledConfigs(String modelCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return maskConfigMapper.findByModelCode(tenantId, modelCode);
    }

    @Override
    public FieldMaskConfig saveConfig(FieldMaskConfig config) {
        Long tenantId = MetaContext.getCurrentTenantId();
        config.setTenantId(tenantId);

        // Check if a config already exists for this model + field
        FieldMaskConfig existing = maskConfigMapper.findByModelAndField(
                tenantId, config.getModelCode(), config.getFieldCode());

        if (existing != null) {
            // Update existing config
            config.setId(existing.getId());
            maskConfigMapper.updateById(config);
            log.info("Updated field mask config: model={}, field={}, type={}",
                    config.getModelCode(), config.getFieldCode(), config.getMaskType());
        } else {
            // Insert new config
            maskConfigMapper.insert(config);
            log.info("Created field mask config: model={}, field={}, type={}",
                    config.getModelCode(), config.getFieldCode(), config.getMaskType());
        }

        evictCache(config.getModelCode());
        return config;
    }

    @Override
    public void deleteConfig(Long id) {
        Long tenantId = MetaContext.getCurrentTenantId();
        FieldMaskConfig config = maskConfigMapper.selectById(id);
        if (config != null && tenantId.equals(config.getTenantId())) {
            maskConfigMapper.deleteByTenantAndId(tenantId, id);
            evictCache(config.getModelCode());
            log.info("Deleted field mask config: id={}, model={}, field={}",
                    id, config.getModelCode(), config.getFieldCode());
        }
    }

    // ==================== Runtime Masking ====================

    @Override
    public List<Map<String, Object>> applyMaskingForList(String modelCode,
                                                          List<Map<String, Object>> records,
                                                          Long userId) {
        return applyMasking(modelCode, records, userId, "list");
    }

    @Override
    public Map<String, Object> applyMaskingForDetail(String modelCode,
                                                      Map<String, Object> record,
                                                      Long userId) {
        if (record == null) {
            return null;
        }
        List<Map<String, Object>> result = applyMasking(modelCode, List.of(record), userId, "detail");
        return result.isEmpty() ? record : result.get(0);
    }

    @Override
    public List<Map<String,Object>> applyMaskingForDetails(String modelCode, List<Map<String,Object>> rows, Long userId) {
        return applyMasking(modelCode, rows, userId, "detail");
    }

    @Override
    public List<Map<String, Object>> applyMaskingForExport(String modelCode,
                                                            List<Map<String, Object>> records,
                                                            Long userId) {
        return applyMasking(modelCode, records, userId, "export");
    }

    @Override
    public String maskValue(String value, String maskType, String maskPattern, String replacementChar) {
        if (value == null || value.isEmpty()) {
            return value;
        }
        String rc = (replacementChar != null && !replacementChar.isEmpty()) ? replacementChar : "*";

        switch (maskType.toLowerCase(Locale.ROOT)) {
            case "phone":
                return maskPhone(value, rc);
            case "email":
                return maskEmail(value, rc);
            case "id_card":
                return maskIdCard(value, rc);
            case "bank_card":
                return maskBankCard(value, rc);
            case "name":
                return maskName(value, rc);
            case "partial":
                return maskPartial(value, maskPattern, rc);
            case "full":
                return rc.repeat(Math.min(value.length(), 10));
            case "hash":
                return maskHash(value);
            case "custom":
                return maskCustom(value, maskPattern, rc);
            default:
                log.warn("Unknown mask type: {}", maskType);
                return value;
        }
    }

    @Override
    public void evictCache(String modelCode) {
        AfterCommitDispatchSupport.afterCommitOrNow(() -> configCacheService.evict(modelCode));
        log.debug("Evicted field mask config cache for model: {}", modelCode);
    }

    // ==================== Private Helpers ====================

    /**
     * Core masking logic: load configs, check role exemptions, apply masks.
     */
    private List<Map<String, Object>> applyMasking(String modelCode,
                                                    List<Map<String, Object>> records,
                                                    Long userId,
                                                    String context) {
        if (records == null || records.isEmpty()) {
            return records;
        }

        Map<String, FieldMaskConfig> fieldMasks = new HashMap<>();
        for (FieldMaskConfig config : getEffectiveConfigs(modelCode, userId, context)) {
            fieldMasks.put(config.getFieldCode(), config);
        }

        if (fieldMasks.isEmpty()) {
            return records;
        }

        // Apply masking to each record
        List<Map<String, Object>> masked = new ArrayList<>(records.size());
        for (Map<String, Object> record : records) {
            Map<String, Object> maskedRecord = new LinkedHashMap<>(record);
            for (Map.Entry<String, FieldMaskConfig> entry : fieldMasks.entrySet()) {
                String fieldCode = entry.getKey();
                if (maskedRecord.containsKey(fieldCode) && maskedRecord.get(fieldCode) != null) {
                    Object original = maskedRecord.get(fieldCode);
                    FieldMaskConfig cfg = entry.getValue();
                    String maskedValue = maskValue(
                            original.toString(),
                            cfg.getMaskType(),
                            cfg.getMaskPattern(),
                            cfg.getReplacementChar());
                    maskedRecord.put(fieldCode, maskedValue);
                }
            }
            masked.add(maskedRecord);
        }

        return masked;
    }

    @Override
    public List<FieldMaskConfig> getEffectiveConfigs(String modelCode, Long userId, String context) {
        List<FieldMaskConfig> applicable = getEnabledConfigs(modelCode).stream()
                .filter(config -> isApplicableToContext(config, context)).toList();
        if (applicable.isEmpty()) return List.of();
        boolean roleExempt = applicable.stream().anyMatch(config ->
                config.getExemptRoles() != null && !config.getExemptRoles().isBlank());
        Set<String> roles = roleExempt ? getUserRoleCodes(userId) : Collections.emptySet();
        boolean permissionExempt = applicable.stream().anyMatch(config ->
                config.getExemptPermissionCodes() != null && !config.getExemptPermissionCodes().isBlank());
        Set<String> permissions = permissionExempt ? getUserPermissionCodes(userId) : Collections.emptySet();
        return applicable.stream().filter(config -> !isExempt(config, roles, permissions)).toList();
    }

    /**
     * Check if a config is applicable to the given context (LIST, DETAIL, EXPORT).
     */
    private boolean isApplicableToContext(FieldMaskConfig config, String context) {
        switch (context) {
            case "list":
                return Boolean.TRUE.equals(config.getApplyToList());
            case "detail":
                return Boolean.TRUE.equals(config.getApplyToDetail());
            case "export":
                return Boolean.TRUE.equals(config.getApplyToExport());
            default:
                return true;
        }
    }

    /**
     * Check if the user is exempt from masking for a given config. A user is exempt when they hold
     * ANY of the config's exempt role codes OR ANY of its exempt permission codes. The latter
     * enables capability-driven field unmasking (e.g. {@code crm.account.contact_unmask}).
     */
    private boolean isExempt(FieldMaskConfig config, Set<String> userRoleCodes, Set<String> userPermissionCodes) {
        return matchesAny(config.getExemptRoles(), userRoleCodes)
                || matchesAny(config.getExemptPermissionCodes(), userPermissionCodes);
    }

    /**
     * True when any comma-separated code in {@code commaSeparated} is present in {@code userCodes}.
     */
    private boolean matchesAny(String commaSeparated, Set<String> userCodes) {
        if (commaSeparated == null || commaSeparated.isBlank()) {
            return false;
        }
        return Arrays.stream(commaSeparated.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .anyMatch(userCodes::contains);
    }

    /**
     * Get the set of permission codes for a user. Fail-secure: on any error returns an empty set
     * (no exemption → value stays masked).
     */
    private Set<String> getUserPermissionCodes(Long userId) {
        try {
            Set<String> codes = userPermissionService.getUserPermissionCodes(userId);
            return codes != null ? codes : Collections.emptySet();
        } catch (Exception e) {
            log.warn("Failed to load user permission codes for masking exemption check: userId={}", userId, e);
            return Collections.emptySet();
        }
    }

    /**
     * Get the set of role codes for a user in the current tenant.
     */
    private Set<String> getUserRoleCodes(Long userId) {
        try {
            Long tenantId = MetaContext.getCurrentTenantId();
            Long memberId = MetaContext.getCurrentMemberId();
            if (memberId == null) {
                return Collections.emptySet();
            }
            List<Role> roles = roleMapper.findByMemberIdAndTenantId(memberId, tenantId);
            return roles.stream()
                    .map(Role::getCode)
                    .collect(Collectors.toSet());
        } catch (Exception e) {
            log.warn("Failed to load user roles for masking exemption check: userId={}", userId, e);
            return Collections.emptySet();
        }
    }

    // ==================== Masking Algorithms ====================

    /**
     * Phone: 138****5678 — show first 3 and last 4 digits.
     */
    private String maskPhone(String phone, String rc) {
        if (phone.length() < 7) {
            return phone;
        }
        return phone.substring(0, 3) + rc.repeat(4) + phone.substring(phone.length() - 4);
    }

    /**
     * Email: gh***@163.com — show first 2 chars and domain.
     */
    private String maskEmail(String email, String rc) {
        int atIndex = email.indexOf('@');
        if (atIndex < 0) {
            return email;
        }
        String local = email.substring(0, atIndex);
        String domain = email.substring(atIndex);
        int showChars = Math.min(2, local.length());
        return local.substring(0, showChars) + rc.repeat(3) + domain;
    }

    /**
     * ID Card: 3201**********1234 — show first 4 and last 4 digits.
     */
    private String maskIdCard(String idCard, String rc) {
        if (idCard.length() < 8) {
            return idCard;
        }
        return idCard.substring(0, 4) + rc.repeat(idCard.length() - 8) + idCard.substring(idCard.length() - 4);
    }

    /**
     * Bank Card: ****5678 — show only last 4 digits.
     */
    private String maskBankCard(String bankCard, String rc) {
        if (bankCard.length() < 4) {
            return bankCard;
        }
        return rc.repeat(bankCard.length() - 4) + bankCard.substring(bankCard.length() - 4);
    }

    /**
     * Name: first character + asterisks.
     */
    private String maskName(String name, String rc) {
        if (name.length() < 2) {
            return name;
        }
        return name.charAt(0) + rc.repeat(name.length() - 1);
    }

    /**
     * Partial: show first N and last M characters.
     * Pattern format: "N,M" (e.g. "3,4").
     */
    private String maskPartial(String value, String pattern, String rc) {
        int firstN = 3;
        int lastM = 4;

        if (pattern != null && pattern.contains(",")) {
            try {
                String[] parts = pattern.split(",");
                firstN = Integer.parseInt(parts[0].trim());
                lastM = Integer.parseInt(parts[1].trim());
            } catch (NumberFormatException e) {
                log.warn("Invalid PARTIAL mask pattern: '{}', using defaults", pattern);
            }
        }

        if (value.length() <= firstN + lastM) {
            // Too short to mask meaningfully
            return value.charAt(0) + rc.repeat(value.length() - 1);
        }

        int maskLen = value.length() - firstN - lastM;
        return value.substring(0, firstN) + rc.repeat(maskLen) + value.substring(value.length() - lastM);
    }

    /**
     * Custom: literal replacement. Regex execution is intentionally avoided
     * because mask patterns are tenant-configured data.
     */
    private String maskCustom(String value, String pattern, String rc) {
        if (pattern == null || pattern.isEmpty()) {
            return value;
        }
        String replacement = rc.repeat(pattern.length());
        StringBuilder masked = new StringBuilder(value.length());
        int fromIndex = 0;
        int matchIndex = value.indexOf(pattern, fromIndex);
        while (matchIndex >= 0) {
            masked.append(value, fromIndex, matchIndex);
            masked.append(replacement);
            fromIndex = matchIndex + pattern.length();
            matchIndex = value.indexOf(pattern, fromIndex);
        }
        masked.append(value, fromIndex, value.length());
        return masked.toString();
    }

    private String maskHash(String value) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(16);
            for (int i = 0; i < 8; i++) {
                sb.append(String.format("%02x", hash[i]));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            log.error("SHA-256 not available for hash masking", e);
            return "********";
        }
    }
}

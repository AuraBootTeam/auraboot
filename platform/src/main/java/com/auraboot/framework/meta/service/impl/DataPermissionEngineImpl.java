package com.auraboot.framework.meta.service.impl;
import com.auraboot.framework.application.security.MachineDataAccessContext;

import com.auraboot.framework.decision.ast.ConditionAstEvaluator;
import com.auraboot.framework.decision.ast.ConditionNode;
import com.auraboot.framework.decision.ast.ConditionToSqlBuilder;
import com.auraboot.framework.decision.ast.DecisionContext;
import com.auraboot.framework.decision.ast.EvalTrace;
import com.auraboot.framework.decision.ast.Scope;
import com.auraboot.framework.decision.ast.Truth;
import com.auraboot.framework.meta.constant.SystemFieldConstants;
import com.auraboot.framework.meta.constant.DataPermissionPolicyVocabulary;
import com.auraboot.framework.meta.dto.FieldMaskRule;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.entity.DataPermissionPolicy;
import com.auraboot.framework.meta.mapper.DataPermissionPolicyMapper;
import com.auraboot.framework.meta.security.SqlSafetyUtils;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.permission.engine.evaluator.DataScopeEvaluator;
import com.auraboot.framework.permission.engine.evaluator.RecordShareEvaluator;
import com.auraboot.framework.permission.engine.model.DataScopeCondition;
import com.auraboot.framework.permission.engine.model.EvaluationStep;
import com.auraboot.framework.permission.engine.model.EvaluationVerdict;
import com.auraboot.framework.permission.engine.model.SharedRootReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.cache.annotation.CacheEvict;
import org.springframework.stereotype.Service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.service.RuntimeAccessReads;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.stream.Collectors;

/**
 * Implementation of DataPermissionEngine.
 * Provides row-level filtering (RLS) and column-level masking.
 *
 * <p>Row-level filtering supports multiple scope types:
 * <ul>
 *   <li>ALL - no filtering</li>
 *   <li>SELF - created_by = userId</li>
 *   <li>DEPARTMENT - created_by IN users of same department</li>
 *   <li>DEPARTMENT_TREE - created_by IN users of department + all sub-departments</li>
 *   <li>PROJECT - records within user's project bindings</li>
 *   <li>CUSTOM - a structured condition AST ({@code condition_ast}) compiled to SQL by the
 *       allowlist {@link com.auraboot.framework.decision.ast.ConditionToSqlBuilder}; legacy
 *       policies may still carry a free-form {@code scope_expression} (deprecated)</li>
 * </ul>
 *
 * <p>When multiple ROW policies apply to the same user/model, they are
 * combined with OR logic (union of accessible data).
 *
 * <h2>SQL building safety</h2>
 *
 * The row-filter builders below assemble SQL fragments via plain Java
 * string concatenation rather than {@code PreparedStatement} parameters.
 * This is intentional and safe for the current call sites:
 *
 * <ul>
 *   <li><b>Numeric values</b> ({@code tenantId}, {@code userId}) are
 *       declared {@code Long} — Java's auto-boxing converts them to plain
 *       digit-only strings via {@code Long.toString()}. There is no path
 *       for non-numeric content to reach these positions.</li>
 *   <li><b>Identifiers</b> ({@code targetField}, {@code deptModelCode},
 *       {@code deptParentField}, {@code projectField}) flow through
 *       {@link SqlSafetyUtils#isValidIdentifier(String)} guards before
 *       interpolation; failures fall through to {@code 1=0}.</li>
 *   <li><b>Inputs</b> originate from {@link MetaContext} (JWT-derived
 *       userId) and {@code DataPermissionPolicy} table rows — never from
 *       request payloads.</li>
 * </ul>
 *
 * <p>The builders previously used {@code String.format("...%d...", longVal)}.
 * That was equally safe (Java's {@code %d} only formats {@link Number}
 * subtypes and throws on anything else) but error-prone in 9-positional
 * format strings with three references to the same variable. The current
 * concat form is mechanically identical at runtime, just easier to audit.
 *
 * <p>If a future change introduces user-controlled string positions here,
 * convert that specific call site to a {@link java.sql.PreparedStatement}
 * or MyBatis {@code #{}} parameter binding — do <em>not</em> rely on
 * {@code SqlSafetyUtils} for free-form value escaping.
 *
 * @since 5.1.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DataPermissionEngineImpl implements DataPermissionEngine {
    @org.springframework.beans.factory.annotation.Autowired
    private RuntimeAccessReads runtimeInputs;


    private final DataPermissionPolicyMapper policyMapper;
    private final DataScopeEvaluator dataScopeEvaluator;
    private final RecordShareEvaluator recordShareEvaluator;
    private final ObjectMapper objectMapper;
    private final RequiredRecordReadGuard requiredReads;

    // Stateless compilers/evaluators for AST-based custom scopes (B2). Not Spring beans — pure.
    private final ConditionToSqlBuilder conditionToSqlBuilder = new ConditionToSqlBuilder();
    private final ConditionAstEvaluator astEvaluator = new ConditionAstEvaluator();

    // ==================== Row-Level Filtering ====================

    @Override
    public String buildRowFilter(Long tenantId, String modelCode, Long userId) {
        // Record-share grants can be created, revoked, or expire at any time. Keep the row
        // filter command-local (DynamicDataQueryScope already deduplicates repeated reads)
        // instead of caching concrete shared record IDs/PIDs across requests.
        return buildRowFilter(tenantId, modelCode, "read", userId);
    }

    @Override
    public String buildRowFilter(Long tenantId, String modelCode, String actionCode, Long userId) {
        String base = baseRowFilter(tenantId, modelCode, actionCode, userId);
        return "read".equals(actionCode) ? appendRequired(base, requiredReads.sqlFilter(tenantId, modelCode, userId, base)) : base;
    }

    @Override
    public String buildRowFilterForRecords(Long tenantId, String modelCode, Long userId, java.util.Set<String> recordPids) {
        if (!requiredReads.isConfigured(modelCode)) return buildRowFilter(tenantId, modelCode, userId);
        if (recordPids==null || recordPids.isEmpty() || recordPids.size()>RequiredReadReferences.MAX_REFERENCES
                || recordPids.stream().anyMatch(pid -> !RequiredReadReferences.pid(pid)))
            throw new com.auraboot.framework.meta.exception.MetaServiceException("Exact required-read candidate identities are invalid");
        String base=baseRowFilter(tenantId, modelCode, "read", userId);
        String ids="AND pid IN ("+recordPids.stream().sorted().map(pid -> "'"+pid+"'")
                .collect(java.util.stream.Collectors.joining(","))+")";
        String admitted=base==null || base.isBlank() ? ids : base+" "+ids;
        // Never cache this subset under a model/user key: another lookup has different exact identities.
        return appendRequired(base, requiredReads.sqlFilter(tenantId, modelCode, userId, admitted));
    }

    @Override
    public String buildRowFilterForQuery(Long tenantId, String modelCode, Long userId,
            List<QueryCondition> conditions, String keyword) {
        String base=baseRowFilter(tenantId,modelCode,"read",userId);
        return appendRequired(base,requiredReads.sqlFilter(tenantId,modelCode,userId,base,true,conditions,keyword));
    }

    @Override
    public String buildRequiredReadFilter(Long tenantId, String modelCode, Long userId) {
        return buildRequiredReadFilterForQuery(tenantId,modelCode,userId,List.of(),null);
    }

    @Override
    public String buildRequiredReadFilterForQuery(Long tenantId, String modelCode, Long userId,
            List<QueryCondition> conditions, String keyword) {
        if (!requiredReads.isConfigured(modelCode)) return "";
        if (MachineDataAccessContext.isActive() && MachineDataAccessContext.requiredReferenceReadScope() != null) {
            MachineDataAccessContext.requireDecision(modelCode).requireAction("read");
            // This explicit path compiles bound machine constraints in the guard, never human defaults.
            return requiredReads.sqlFilter(tenantId,modelCode,userId,"",false,conditions,keyword);
        }
        String permit = CommandPermitDataAccess.rowFilter(modelCode, userId);
        return requiredReads.sqlFilter(tenantId, modelCode, userId,
                permit != null ? permit : baseRowFilter(tenantId, modelCode, "read", userId), permit == null,conditions,keyword);
    }

    @Override
    public String buildRequiredReadFilter(Long tenantId, String modelCode, Long userId, String admittedRootFilter, boolean applyDomain) {
        return requiredReads.sqlFilter(tenantId, modelCode, userId, admittedRootFilter, applyDomain);
    }

    @Override
    public void requireRecordReads(String modelCode, Map<String, Object> record) { requiredReads.require(modelCode, record); }

    private static String appendRequired(String base, String required) {
        if (required == null) throw new IllegalStateException("Required-read filtering must return an explicit predicate");
        return required.isBlank() ? base : (base == null || base.isBlank() ? required : base + " " + required);
    }

    private String baseRowFilter(Long tenantId, String modelCode, String actionCode, Long userId) {
        // Machine paths must use bound constraints; unadapted SQL callers cannot inherit human defaults.
        if (MachineDataAccessContext.isActive()) return "AND 1 = 0";
        // Phase 2: findEffectivePolicies joins ab_user_role on member_id.
        // Get memberId from MetaContext; fall back to userId for backward compat (scheduled tasks etc.)
        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        if (memberId == null) {
            // No memberId available — no policies can match via role binding
            return "";
        }

        // 1. Build policy-based row filter (legacy DataPermissionPolicy)
        String policyFilter = buildPolicyRowFilter(tenantId, modelCode, userId, memberId);

        // 2. Build data scope filter (new ab_role_data_scope)
        String dataScopeFilter = buildDataScopeFilter(memberId, modelCode, actionCode);

        // 3. Combine: both are AND conditions, concatenate them
        StringBuilder result = new StringBuilder();
        if (policyFilter != null && !policyFilter.isBlank()) {
            result.append(policyFilter);
        }
        if (dataScopeFilter != null && !dataScopeFilter.isBlank()) {
            if (result.length() > 0) {
                result.append(" ");
            }
            result.append(dataScopeFilter);
        }
        return result.toString();
    }

    /**
     * Build row filter from legacy DataPermissionPolicy table.
     */
    private String buildPolicyRowFilter(Long tenantId, String modelCode, Long userId, Long memberId) {
        List<DataPermissionPolicy> policies = getEffectivePolicies(tenantId, modelCode, memberId);

        List<DataPermissionPolicy> rowPolicies = policies.stream()
                .filter(p -> "row".equals(DataPermissionPolicyVocabulary.token(p.getPolicyType())))
                .collect(Collectors.toList());

        if (rowPolicies.isEmpty()) {
            return "";
        }

        // If any policy grants ALL access, no filter needed
        boolean hasAllAccess = rowPolicies.stream()
                .anyMatch(p -> "all".equals(DataPermissionPolicyVocabulary.token(p.getScopeType())));
        if (hasAllAccess) {
            return "";
        }

        // Build individual filter fragments for each policy
        List<String> fragments = new ArrayList<>();
        for (DataPermissionPolicy policy : rowPolicies) {
            String fragment = buildSingleRowFilterFragment(policy, userId);
            if (fragment != null && !fragment.isBlank()) {
                fragments.add(fragment);
            }
        }

        if (fragments.isEmpty()) {
            return "";
        }

        if (fragments.size() == 1) {
            return "AND " + fragments.get(0);
        }
        return "AND (" + String.join(" OR ", fragments) + ")";
    }

    @Override
    public List<Map<String, Object>> filterRecords(Long tenantId, String modelCode, Long userId,
                                                    List<Map<String, Object>> records) {
        var filtered = baseFilterRecords(tenantId, modelCode, userId, records);
        return filtered == null ? null : filtered.stream().filter(record -> requiredReadAllows(modelCode, record)).toList();
    }

    private List<Map<String, Object>> baseFilterRecords(Long tenantId, String modelCode, Long userId,
                                                    List<Map<String, Object>> records) {
        if (records == null || records.isEmpty()) {
            return records;
        }

        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        if (memberId == null) {
            return records;
        }
        List<DataPermissionPolicy> policies = getEffectivePolicies(tenantId, modelCode, memberId);
        List<DataPermissionPolicy> rowPolicies = policies.stream()
                .filter(p -> "row".equals(DataPermissionPolicyVocabulary.token(p.getPolicyType())))
                .collect(Collectors.toList());

        List<Map<String, Object>> policyFiltered = records;

        // ANY policy with ALL scope = allow all
        boolean hasAllAccess = rowPolicies.stream()
                .anyMatch(p -> "all".equals(DataPermissionPolicyVocabulary.token(p.getScopeType())));
        if (!rowPolicies.isEmpty() && !hasAllAccess) {
            // Filter each record: a record passes if ANY policy allows it (OR logic)
            policyFiltered = records.stream()
                    .filter(record -> rowPolicies.stream()
                            .anyMatch(policy -> recordMatchesPolicy(policy, userId, record)))
                    .collect(Collectors.toList());
        }

        return policyFiltered.stream()
                .filter(record -> dataScopeAllows(memberId, modelCode, "read", record))
                .collect(Collectors.toList());
    }

    @Override
    public boolean canAccessRecord(Long tenantId, String modelCode, Long userId,
                                   Map<String, Object> record) {
        return canAccessRecord(tenantId, modelCode, "read", userId, record);
    }

    @Override
    public boolean canAccessRecord(Long tenantId, String modelCode, String actionCode, Long userId,
                                   Map<String, Object> record) {
        if (!baseCanAccessRecord(tenantId, modelCode, actionCode, userId, record)) return false;
        return !"read".equals(actionCode) || requiredReadAllows(modelCode, record);
    }

    private boolean requiredReadAllows(String modelCode, Map<String, Object> record) {
        try { requiredReads.require(modelCode, record); return true; }
        catch (org.springframework.security.access.AccessDeniedException denied) { return false; }
    }

    private boolean baseCanAccessRecord(Long tenantId, String modelCode, String actionCode, Long userId,
                                   Map<String, Object> record) {
        if (MachineDataAccessContext.isActive()) {
            var decision = MachineDataAccessContext.requireDecision(modelCode);
            decision.requireAction(actionCode);
            return decision.permits(record);
        }
        if (record == null) {
            return false;
        }

        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        if (memberId == null) {
            return true; // No member context = allow (backward compat)
        }
        List<DataPermissionPolicy> policies = getEffectivePolicies(tenantId, modelCode, memberId);
        List<DataPermissionPolicy> rowPolicies = policies.stream()
                .filter(p -> "row".equals(DataPermissionPolicyVocabulary.token(p.getPolicyType())))
                .collect(Collectors.toList());

        // ANY policy with ALL scope = allow all
        boolean hasAllAccess = rowPolicies.stream()
                .anyMatch(p -> "all".equals(DataPermissionPolicyVocabulary.token(p.getScopeType())));
        if (!rowPolicies.isEmpty() && !hasAllAccess) {
            boolean policyAllows = rowPolicies.stream()
                    .anyMatch(policy -> recordMatchesPolicy(policy, userId, record));
            if (!policyAllows) {
                return false;
            }
        }

        return dataScopeAllows(memberId, modelCode, actionCode, record);
    }

    @Override
    public boolean canAccessHistoricalRecord(Long tenantId, String modelCode, Long userId, Long memberId,
                                             Map<String, Object> record) {
        return baseCanAccessHistoricalRecord(tenantId, modelCode, userId, memberId, record) && requiredReadAllows(modelCode, record);
    }

    private boolean baseCanAccessHistoricalRecord(Long tenantId, String modelCode, Long userId, Long memberId,
                                             Map<String, Object> record) {
        if (tenantId == null || userId == null || memberId == null || record == null) return false;
        var policies = getEffectivePolicies(tenantId, modelCode, memberId).stream()
                .filter(policy -> "row".equals(DataPermissionPolicyVocabulary.token(policy.getPolicyType()))).toList();
        if (!policies.isEmpty() && policies.stream().noneMatch(policy -> {
            String type = DataPermissionPolicyVocabulary.token(policy.getScopeType());
            if ("all".equals(type)) return true;
            if ("self".equals(type)) return matchesSelf(userId, record);
            if ("custom".equals(type) && policy.getConditionAst() != null) return matchesCustom(policy, userId, record);
            // Legacy SQL, department and project approximations are not historical authorization.
            return false;
        })) return false;
        var condition = dataScopeEvaluator.getHistoricalCondition(memberId, modelCode, "read");
        if (condition == null || !Set.of("all", "not_configured", "none", "self", "dept", "dept_and_sub")
                .contains(condition.scopeType())) return false;
        var share = recordShareEvaluator.evaluate(memberId, modelCode, "read", record);
        if (share != null && share.verdict() == EvaluationVerdict.ALLOW) return true;
        var step = dataScopeEvaluator.evaluateHistorical(memberId, modelCode, "read", record);
        return step != null && step.verdict() != EvaluationVerdict.DENY;
    }

    // ==================== Column-Level Masking ====================

    @Override
    public List<FieldMaskRule> getFieldMaskRules(Long tenantId, String modelCode, Long userId) {
        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        if (memberId == null) {
            return Collections.emptyList();
        }
        List<DataPermissionPolicy> policies = getEffectivePolicies(tenantId, modelCode, memberId);

        return policies.stream()
                .filter(p -> "column".equals(DataPermissionPolicyVocabulary.token(p.getPolicyType())))
                .map(p -> FieldMaskRule.builder()
                        .fieldCode(p.getFieldCode())
                        .maskType(p.getMaskType())
                        .maskExpression(p.getMaskExpression())
                        .build())
                .collect(Collectors.toList());
    }

    @Override
    public Set<String> getNonWritableFields(Long tenantId, String modelCode, Long userId) {
        return DynamicDataQueryScope.nonWritableFields(
                tenantId,
                modelCode,
                userId,
                () -> loadNonWritableFields(tenantId, modelCode));
    }

    private Set<String> loadNonWritableFields(Long tenantId, String modelCode) {
        // Keep this command-local rather than globally cached so policy changes
        // are visible to the next command without additional eviction wiring.
        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        if (memberId == null) {
            return Collections.emptySet();
        }
        List<DataPermissionPolicy> policies = getEffectivePolicies(tenantId, modelCode, memberId);
        return policies.stream()
                .filter(p -> "field_write".equals(DataPermissionPolicyVocabulary.token(p.getPolicyType())))
                .map(DataPermissionPolicy::getFieldCode)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
    }

    private List<DataPermissionPolicy> getEffectivePolicies(
            Long tenantId,
            String modelCode,
            Long memberId) {
        var policies=DynamicDataQueryScope.effectivePolicies(
                tenantId,
                modelCode,
                memberId,
                () -> {
                    if (runtimeInputs == null || !MetaContext.exists()
                            || !Objects.equals(memberId, MetaContext.getCurrentMemberId()))
                        return policyMapper.findEffectivePolicies(tenantId, modelCode, memberId);
                    // Keep the private rows internal. All AST/row decisions still run per request.
                    return runtimeInputs.lookup(tenantId, modelCode, RuntimeAccessReads.Input.POLICY,
                            () -> policyMapper.findEffectivePolicies(tenantId, modelCode, memberId));
                });
        if(policies.stream().anyMatch(policy->!DataPermissionPolicyVocabulary.supportedType(policy.getPolicyType())))
            throw new org.springframework.security.access.AccessDeniedException("Stored data permission policy type is unsupported");
        return policies;
    }

    @Override
    public List<Map<String, Object>> applyFieldMasking(
            List<Map<String, Object>> records, List<FieldMaskRule> rules) {
        if (records == null || records.isEmpty() || rules == null || rules.isEmpty()) {
            return records;
        }

        Map<String, FieldMaskRule> ruleMap = rules.stream()
                .collect(Collectors.toMap(FieldMaskRule::getFieldCode, r -> r,
                        (a, b) -> "hide".equalsIgnoreCase(b.getMaskType()) ? b : a));

        List<Map<String, Object>> result = new ArrayList<>(records.size());
        for (Map<String, Object> record : records) {
            Map<String, Object> masked = new LinkedHashMap<>(record);
            for (Map.Entry<String, FieldMaskRule> entry : ruleMap.entrySet()) {
                String fieldCode = entry.getKey();
                if (masked.containsKey(fieldCode)) {
                    Object originalValue = masked.get(fieldCode);
                    masked.put(fieldCode, applyMask(originalValue, entry.getValue()));
                }
            }
            result.add(masked);
        }
        return result;
    }

    // ==================== Cache Eviction ====================

    /**
     * Evict cached mask rules for a tenant. Should be called when policies or
     * role bindings change. Row filters are intentionally uncached (record-share
     * grants can be created, revoked, or expire at any time — #1602).
     */
    @CacheEvict(value = "dataPermissionMaskRules", allEntries = true)
    public void evictCache() {
        log.info("Evicted all data permission engine caches");
    }

    // ==================== Private: Data Scope SQL Generation ====================

    /**
     * Build SQL fragment from ab_role_data_scope via DataScopeEvaluator.
     *
     * @param memberId  tenant member ID
     * @param modelCode model code (used as resource code)
     * @return SQL fragment like "AND created_by = 123" or empty string
     */
    private String buildDataScopeFilter(Long memberId, String modelCode, String actionCode) {
        String resolvedAction = actionCode != null && !actionCode.isBlank() ? actionCode : "read";
        DataScopeCondition condition = dataScopeEvaluator.getCondition(memberId, modelCode, resolvedAction);
        String sql = dataScopeConditionToSql(condition);
        if (sql != null && !sql.isBlank()) {
            return "AND " + sql;
        }
        return "";
    }

    /**
     * Apply the role data-scope guard to in-memory record checks.
     */
    private boolean dataScopeAllows(Long memberId, String modelCode, String actionCode, Map<String, Object> record) {
        String resolvedAction = actionCode != null && !actionCode.isBlank() ? actionCode : "read";
        EvaluationStep shareStep = recordShareEvaluator.evaluate(memberId, modelCode, resolvedAction, record);
        if (shareStep != null && shareStep.verdict() == EvaluationVerdict.ALLOW) {
            return true;
        }
        EvaluationStep step = dataScopeEvaluator.evaluate(memberId, modelCode, resolvedAction, record);
        return step == null || step.verdict() != EvaluationVerdict.DENY;
    }

    /**
     * Convert a DataScopeCondition to a raw SQL condition fragment (without AND prefix).
     */
    private String dataScopeConditionToSql(DataScopeCondition condition) {
        if (condition == null || "all".equals(condition.scopeType())) {
            return null;
        }
        String scopePredicate = dataScopePredicate(condition);
        String sharedPredicate = sharedRecordPredicate(condition);
        if (sharedPredicate == null) {
            return scopePredicate;
        }
        if (scopePredicate == null || "1 = 0".equals(scopePredicate)) {
            return sharedPredicate;
        }
        return "(" + scopePredicate + " OR " + sharedPredicate + ")";
    }

    /**
     * Build the owner/department part of a data-scope predicate.
     */
    private String dataScopePredicate(DataScopeCondition condition) {
        if ("none".equals(condition.scopeType())) {
            return "1 = 0";
        }
        if ("self".equals(condition.scopeType())) {
            // Validate the field identifier — mirror the fail-secure "1 = 0" guard the row-policy
            // builder already applies. The value is context-derived (userId/userPid), but string
            // values still get quote-escaped below.
            if (!SqlSafetyUtils.isValidIdentifier(condition.ownerField())) {
                log.warn("Invalid owner field in SELF data scope: {}", condition.ownerField());
                return "1 = 0";
            }
            Object ownerValue = condition.ownerValue();
            if (ownerValue == null) {
                log.warn("SELF data scope for field {} has no owner value; failing secure", condition.ownerField());
                return "1 = 0";
            }
            if (ownerValue instanceof Number) {
                return condition.ownerField() + " = " + ownerValue;
            }
            // String owner value (userPid against a varchar/ULID owner column): quote + escape
            return condition.ownerField() + " = '" + String.valueOf(ownerValue).replace("'", "''") + "'";
        }
        if ("dept".equals(condition.scopeType()) || "dept_and_sub".equals(condition.scopeType())
                || "team".equals(condition.scopeType())) {
            if (condition.deptPids() == null || condition.deptPids().isEmpty()) {
                return "1 = 0";
            }
            // Department PIDs are strings, need quoting for SQL
            String pidList = condition.deptPids().stream()
                    .map(pid -> "'" + pid.replace("'", "''") + "'")
                    .collect(Collectors.joining(","));
            if (condition.deptOwnerField() != null && !condition.deptOwnerField().isBlank()) {
                if (!SqlSafetyUtils.isValidIdentifier(condition.deptOwnerField())) {
                    log.warn("Invalid department-owner field in DEPT data scope: {}",
                            condition.deptOwnerField());
                    return "1 = 0";
                }
                Long tenantId = MetaContext.exists() ? MetaContext.getCurrentTenantId() : null;
                if (tenantId == null) {
                    log.warn("Owner-derived DEPT data scope has no tenant context; failing secure");
                    return "1 = 0";
                }
                // org_emp_user_id is varchar while owner-derived fields may be numeric
                // (created_by) or varchar (pid columns); compare as text so both work.
                return "CAST(" + condition.deptOwnerField() + " AS VARCHAR)"
                        + " IN (SELECT org_emp_user_id FROM mt_org_employee"
                        + " WHERE tenant_id = " + tenantId
                        + " AND deleted_flag = FALSE"
                        + " AND org_emp_dept_id IN (" + pidList + "))";
            }
            if (!SqlSafetyUtils.isValidIdentifier(condition.deptField())) {
                log.warn("Invalid dept field in DEPT data scope: {}", condition.deptField());
                return "1 = 0";
            }
            return condition.deptField() + " IN (" + pidList + ")";
        }
        return null;
    }

    /**
     * Build the explicit ReBAC exception for list queries using fixed system columns only.
     */
    private String sharedRecordPredicate(DataScopeCondition condition) {
        List<String> predicates = new ArrayList<>(2);
        if (!condition.sharedRecordIds().isEmpty()) {
            String ids = condition.sharedRecordIds().stream()
                    .filter(Objects::nonNull)
                    .distinct()
                    .map(String::valueOf)
                    .collect(Collectors.joining(","));
            if (!ids.isBlank()) {
                predicates.add("id IN (" + ids + ")");
            }
        }
        if (!condition.sharedRecordPids().isEmpty()) {
            String pids = condition.sharedRecordPids().stream()
                    .filter(Objects::nonNull)
                    .map(String::trim)
                    .filter(pid -> !pid.isEmpty())
                    .distinct()
                    .map(pid -> "'" + pid.replace("'", "''") + "'")
                    .collect(Collectors.joining(","));
            if (!pids.isBlank()) {
                predicates.add("pid IN (" + pids + ")");
            }
        }
        for (SharedRootReference reference : condition.sharedRootReferences()) {
            if (reference.rootRecordPids().isEmpty()) {
                continue;
            }
            if (!SqlSafetyUtils.isValidIdentifier(reference.referenceField())) {
                log.warn("Invalid reference field in shared-root surface: {}",
                        reference.referenceField());
                continue;
            }
            String rootPids = reference.rootRecordPids().stream()
                    .filter(Objects::nonNull)
                    .map(String::trim)
                    .filter(pid -> !pid.isEmpty())
                    .distinct()
                    .map(pid -> "'" + pid.replace("'", "''") + "'")
                    .collect(Collectors.joining(","));
            if (!rootPids.isBlank()) {
                predicates.add(reference.referenceField() + " IN (" + rootPids + ")");
            }
        }
        if (predicates.isEmpty()) {
            return null;
        }
        return predicates.size() == 1 ? predicates.getFirst() : "(" + String.join(" OR ", predicates) + ")";
    }

    // ==================== Private: Row Filter SQL Generation ====================

    /**
     * Build a single SQL fragment for one row policy (without the "and" prefix).
     * Returns the raw condition, e.g. "created_by = 123".
     */
    private String buildSingleRowFilterFragment(DataPermissionPolicy policy, Long userId) {
        String scopeType = DataPermissionPolicyVocabulary.token(policy.getScopeType());
        if (scopeType.isEmpty()) {
            return "1=0";
        }

        switch (scopeType) {
            case "all":
                // Should not reach here (checked earlier), but handle gracefully
                return "";

            case "self":
                return "created_by = " + userId;

            case "department":
                // Use scope_expression as the field to match, default to created_by.
                // The filter checks: records created by anyone in the same department.
                // Since ab_user has no department_id, we use the dynamic org table approach:
                // scope_expression should contain the department field code on the target model,
                // e.g. "pe_emp_dept_id" or fall back to created_by matching via user-department lookup.
                return buildDepartmentFilter(policy, userId, false);

            case "department_tree":
                // Like DEPARTMENT, but includes all sub-departments (recursive).
                return buildDepartmentFilter(policy, userId, true);

            case "project":
                return buildProjectFilter(policy, userId);

            case "custom":
                return buildCustomFilter(policy, userId);

            default:
                log.warn("Unknown scope type '{}' in policy pid={}", scopeType, policy.getPid());
                return "1=0";
        }
    }

    /**
     * Build department-based row filter.
     *
     * <p>The scope_expression field is interpreted as: "departmentFieldCode:departmentModelCode"
     * e.g. "org_emp_dept_id:org_department" or just "org_emp_dept_id" (defaults to org_department).
     *
     * <p>For simple use case, falls back to created_by-based filtering when no expression set.
     */
    private String buildDepartmentFilter(DataPermissionPolicy policy, Long userId, boolean includeSubDepts) {
        String expr = policy.getScopeExpression();
        Long tenantId = policy.getTenantId();

        if (expr == null || expr.isBlank()) {
            // No expression configured: fall back to created_by = userId (safest default)
            log.debug("No scope_expression for DEPARTMENT scope, falling back to SELF filter for policy pid={}",
                    policy.getPid());
            return "created_by = " + userId;
        }

        // Parse expression format: "targetField" or "targetField:deptModelCode:deptParentField"
        String[] parts = expr.split(":");
        String targetField = parts[0].trim();

        // Validate field name to prevent SQL injection
        if (!SqlSafetyUtils.isValidIdentifier(targetField)) {
            log.warn("Invalid target field name in DEPARTMENT scope: {}", targetField);
            return "1=0";
        }

        if (includeSubDepts && parts.length >= 3) {
            // DEPARTMENT_TREE with recursive CTE
            String deptModelCode = parts[1].trim();
            String deptParentField = parts[2].trim();

            if (!SqlSafetyUtils.isValidIdentifier(deptModelCode) || !SqlSafetyUtils.isValidIdentifier(deptParentField)) {
                log.warn("Invalid identifiers in DEPARTMENT_TREE scope expression: {}", expr);
                return "1=0";
            }

            // Build a recursive CTE to find all sub-departments
            // Note: the dynamic table name is "mt_{modelCode}" with hyphens replaced
            String deptTable = SystemFieldConstants.DYNAMIC_TABLE_PREFIX + deptModelCode.replace("-", "_");

            // Concat form (was String.format with 9 positional %s/%d args, error-prone with 3 references to tenantId).
            // tenantId / userId are Long → Long.toString() via auto-boxing → digit-only string.
            // targetField / deptTable / deptParentField are SqlSafetyUtils-validated above.
            return targetField + " IN ("
                    + "WITH RECURSIVE dept_tree(id, lvl) AS ("
                    + "  SELECT id, 1 FROM " + deptTable + " WHERE tenant_id = " + tenantId + " AND id IN ("
                    + "    SELECT " + targetField + " FROM " + deptTable + " WHERE tenant_id = " + tenantId + " AND created_by = " + userId
                    + "  )"
                    + "  UNION ALL"
                    + "  SELECT d.id, dt.lvl + 1 FROM " + deptTable + " d INNER JOIN dept_tree dt ON d." + deptParentField + " = dt.id"
                    + "    WHERE d.tenant_id = " + tenantId + " AND dt.lvl < 10"
                    + ") SELECT id FROM dept_tree"
                    + ")";
        } else {
            // Simple DEPARTMENT: match records where targetField equals user's department
            // Find user's department by looking at records created by this user
            String deptTable = SystemFieldConstants.DYNAMIC_TABLE_PREFIX + (parts.length >= 2 ? parts[1].trim() : "org_department").replace("-", "_");

            if (parts.length >= 2 && !SqlSafetyUtils.isValidIdentifier(parts[1].trim())) {
                log.warn("Invalid department model code in scope expression: {}", expr);
                return "1=0";
            }

            // tenantId / userId are Long; targetField / deptTable validated above.
            return targetField + " IN (SELECT " + targetField + " FROM " + deptTable
                    + " WHERE tenant_id = " + tenantId + " AND created_by = " + userId
                    + " AND " + targetField + " IS NOT NULL)";
        }
    }

    /**
     * Build project-based row filter.
     */
    private String buildProjectFilter(DataPermissionPolicy policy, Long userId) {
        String projectField = policy.getScopeExpression();
        if (projectField == null || projectField.isBlank()) {
            projectField = "project_pid";
        }

        if (!SqlSafetyUtils.isValidIdentifier(projectField)) {
            log.warn("Invalid PROJECT scope field name rejected: {}", projectField);
            return "1=0";
        }

        Long tenantId = policy.getTenantId();
        // projectField validated above; tenantId / userId are Long.
        return projectField + " IN (SELECT project_pid FROM ab_user_project_binding"
                + " WHERE tenant_id = " + tenantId + " AND user_id = " + userId + ")";
    }

    /**
     * Build custom row filter.
     *
     * <p>Preferred path (B2): a structured {@code condition_ast} compiled by the allowlist
     * {@link ConditionToSqlBuilder} (validated identifiers + escaped/typed literals + whitelisted
     * operators). Falls back to the legacy free-form {@code scope_expression} (deprecated blocklist
     * path) only when no AST is configured.
     */
    private String buildCustomFilter(DataPermissionPolicy policy, Long userId) {
        if (policy.getConditionAst() != null) {
            return buildAstRowFilter(policy, userId);
        }
        return buildLegacyExpressionFilter(policy, userId);
    }

    /**
     * Compile a structured {@code condition_ast} to a safe SQL WHERE fragment. Any node that cannot
     * be safely translated (or an unparseable AST) fails closed to {@code 1=0}.
     */
    private String buildAstRowFilter(DataPermissionPolicy policy, Long userId) {
        ConditionNode ast = parseConditionAst(policy);
        if (ast == null) {
            return "1=0";
        }
        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        ConditionToSqlBuilder.Bindings bindings = new ConditionToSqlBuilder.Bindings() {
            @Override
            public String column(String recordPath) {
                String col = recordPath.startsWith("data.") ? recordPath.substring("data.".length()) : recordPath;
                return SqlSafetyUtils.isValidIdentifier(col) ? col : null;
            }

            @Override
            public Object resolve(Scope scope, String path) {
                return switch (scope) {
                    case ACTOR -> switch (path) {
                        case "id", "userId" -> userId;
                        case "memberId" -> memberId;
                        default -> null;
                    };
                    case TENANT -> "id".equals(path) ? policy.getTenantId() : null;
                    default -> null;
                };
            }
        };
        try {
            return conditionToSqlBuilder.toSql(ast, bindings);
        } catch (ConditionToSqlBuilder.RejectedConditionException e) {
            log.warn("Rejected CUSTOM condition_ast for policy pid={}: {}", policy.getPid(), e.getMessage());
            return "1=0";
        }
    }

    /**
     * Legacy free-form SQL expression with variable substitution (#userId, #user.id, #tenantId).
     * Deprecated in favour of {@code condition_ast}; retained for policies authored before B2.
     */
    private String buildLegacyExpressionFilter(DataPermissionPolicy policy, Long userId) {
        String expr = policy.getScopeExpression();
        if (expr == null || expr.isBlank()) {
            return "1=0";
        }

        // Variable substitution
        String resolved = expr
                .replace("#userId", String.valueOf(userId))
                .replace("#user.id", String.valueOf(userId))
                .replace("#tenantId", String.valueOf(policy.getTenantId()));

        // Security: validate as SQL fragment (stricter than containsDangerousPatterns)
        try {
            SqlSafetyUtils.validateSqlFragment(resolved);
        } catch (IllegalArgumentException e) {
            log.warn("Dangerous CUSTOM scope expression rejected: expr='{}', reason='{}'", expr, e.getMessage());
            return "1=0";
        }

        return resolved;
    }

    /**
     * Parse a policy's stored {@code condition_ast} into a {@link ConditionNode}. The value may be a
     * raw JSON {@code String} (custom mapper {@code @Select} queries that bypass the entity's
     * JacksonTypeHandler) or an already-parsed map (BaseMapper reads) — both are handled. A malformed
     * AST yields {@code null} (caller denies) rather than throwing out of the hot path.
     */
    private ConditionNode parseConditionAst(DataPermissionPolicy policy) {
        Object raw = policy.getConditionAst();
        if (raw == null) {
            return null;
        }
        try {
            if (raw instanceof String s) {
                return s.isBlank() ? null : objectMapper.readValue(s, ConditionNode.class);
            }
            return objectMapper.convertValue(raw, ConditionNode.class);
        } catch (Exception e) {
            // CATCH: read-side conversion of stored AST; a malformed AST must not throw out of the
            // filter path — it is surfaced as a fail-closed deny by the caller.
            log.warn("Failed to parse condition_ast for policy pid={}: {}", policy.getPid(), e.getMessage());
            return null;
        }
    }

    // ==================== Private: Post-Query Record Matching ====================

    /**
     * Check if a single record matches a given row policy.
     * Used for post-query filtering when SQL-level filtering is not possible.
     */
    private boolean recordMatchesPolicy(DataPermissionPolicy policy, Long userId,
                                        Map<String, Object> record) {
        String scopeType = DataPermissionPolicyVocabulary.token(policy.getScopeType());
        if ("all".equals(scopeType)) return true;
        if (scopeType.isEmpty()) return false;

        switch (scopeType) {
            case "self":
                return matchesSelf(userId, record);

            case "department":
            case "department_tree":
                // For post-query filtering, we compare field values directly.
                // The scope_expression field identifies which record field to check.
                return matchesDepartment(policy, userId, record);

            case "project":
                // Post-query project check would need project binding data.
                // For simplicity, fall back to created_by check.
                return matchesSelf(userId, record);

            case "custom":
                return matchesCustom(policy, userId, record);

            default:
                log.warn("Unknown scope type for record matching: {}", scopeType);
                return false;
        }
    }

    /**
     * Post-query evaluation of a CUSTOM scope. When a structured {@code condition_ast} is configured
     * (B2) it is evaluated in-memory against the record under the same three-valued logic as the SQL
     * path (only TRUE matches; UNKNOWN/FALSE deny). A legacy free-form SQL expression cannot be
     * evaluated in-memory and falls back to a SELF check (safe default).
     */
    private boolean matchesCustom(DataPermissionPolicy policy, Long userId, Map<String, Object> record) {
        if (policy.getConditionAst() == null) {
            if(policy.getScopeExpression()==null || policy.getScopeExpression().isBlank()) return false;
            log.debug("Legacy CUSTOM expression not evaluable post-query, falling back to SELF for policy pid={}",
                    policy.getPid());
            return matchesSelf(userId, record);
        }
        ConditionNode ast = parseConditionAst(policy);
        if (ast == null) {
            return false; // unparseable → deny
        }
        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        Map<String, Object> actor = new HashMap<>();
        actor.put("id", userId);
        actor.put("userId", userId);
        if (memberId != null) {
            actor.put("memberId", memberId);
        }
        DecisionContext ctx = DecisionContext.builder()
                .record(record)
                .put(Scope.ACTOR, actor)
                .put(Scope.TENANT, Map.of("id", policy.getTenantId()))
                .build();
        EvalTrace trace = astEvaluator.evaluate(ast, ctx);
        return trace.result() == Truth.TRUE;
    }

    /**
     * Check if the record was created by the given user.
     */
    private boolean matchesSelf(Long userId, Map<String, Object> record) {
        Object createdBy = record.get("created_by");
        if (createdBy == null) {
            return false;
        }
        if (createdBy instanceof Number) {
            return ((Number) createdBy).longValue() == userId;
        }
        return String.valueOf(userId).equals(String.valueOf(createdBy));
    }

    /**
     * Check if a record's department field matches the user's department scope.
     * For post-query filtering, this is a simplified check based on available record fields.
     */
    private boolean matchesDepartment(DataPermissionPolicy policy, Long userId,
                                      Map<String, Object> record) {
        String expr = policy.getScopeExpression();
        if (expr == null || expr.isBlank()) {
            // No expression = fall back to created_by
            return matchesSelf(userId, record);
        }

        // The first part of the expression is the target field
        String targetField = expr.split(":")[0].trim();
        Object recordDeptValue = record.get(targetField);

        if (recordDeptValue == null) {
            // If the field is not present, fall back to created_by check
            return matchesSelf(userId, record);
        }

        // For post-query filtering, we check if created_by matches
        // (a more complete implementation would load user-department mapping)
        return matchesSelf(userId, record);
    }

    // ==================== Private: Masking ====================

    private Object applyMask(Object value, FieldMaskRule rule) {
        if (value == null) {
            return null;
        }

        String maskType = rule.getMaskType();
        if (maskType == null) {
            return null;
        }

        switch (maskType.toLowerCase(java.util.Locale.ROOT)) {
            case "hide":
                return null;
            case "partial":
                return applyPartialMask(value.toString());
            case "hash":
                return applyHashMask(value.toString());
            case "custom":
                return applyCustomMask(value, rule.getMaskExpression());
            default:
                log.warn("Unknown mask type: {}", maskType);
                return null;
        }
    }

    private String applyPartialMask(String value) {
        if (value.length() <= 2) {
            return "**";
        }
        if (value.length() <= 6) {
            return value.charAt(0) + "***" + value.charAt(value.length() - 1);
        }
        // Show first 3 and last 4 characters
        String prefix = value.substring(0, 3);
        String suffix = value.substring(value.length() - 4);
        return prefix + "****" + suffix;
    }

    private String applyHashMask(String value) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 8; i++) {
                sb.append(String.format("%02x", hash[i]));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            log.error("SHA-256 not available for hash masking", e);
            return "********";
        }
    }

    private Object applyCustomMask(Object value, String expression) {
        if (expression == null || expression.isBlank()) {
            return value;
        }
        // For custom expressions, apply simple pattern-based replacement
        // More complex SpEL evaluation can be added later
        return "***";
    }

    // ==================== Private: Security Utilities ====================

    // isValidIdentifier() and containsDangerousSql() removed — replaced by SqlSafetyUtils
}

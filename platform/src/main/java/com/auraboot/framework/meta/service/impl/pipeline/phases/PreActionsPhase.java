package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.plugin.extension.WorkflowCapability;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPhase;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.meta.service.impl.pipeline.PreActionConstants;
import com.auraboot.framework.meta.service.impl.pipeline.RecordSnapshotReader;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.annotation.Order;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import java.lang.reflect.Array;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Runs pre-flight actions declared in {@code CommandDefinition.preActions} before
 * the payload is persisted. Sits between {@link AssertPhase} and
 * {@link PreInvariantPhase} so it executes inside the guarded-phase block but
 * before any state transition / roll-up / field-map work.
 *
 * <p>Currently supports a single action type, {@link PreActionConstants#TYPE_RUN_RULE}
 * ({@code "bpm:run-rule"}):
 * <pre>
 * {
 *   "type": "bpm:run-rule",
 *   "ruleCode": "wd_leave_validation",
 *   "contextLookup": [
 *     {
 *       "modelCode": "wd_leave_balance",
 *       "filters": [{"field": "wd_bal_employee", "op": "=", "value": "${payload.wd_req_applicant}"}],
 *       "exposeAs": "balance"
 *     }
 *   ],
 *   "facts": {
 *     "type": "${payload.wd_req_type}",
 *     "days": "${payload.wd_req_days}",
 *     "balanceRemaining": "${balance.wd_bal_annual_remaining}"
 *   }
 * }
 * </pre>
 *
 * <p>Placeholders {@code ${payload.*}} / {@code ${currentRecord.*}} /
 * {@code ${<exposeAs>.*}} are resolved against the current payload, any loaded
 * {@code currentRecord} snapshot, and the results of each {@code contextLookup}.
 * The builtin {@code ${system.year}} / {@code ${system.month}} / {@code
 * ${system.day}} / {@code ${system.date}} placeholders expose the server clock
 * for time-scoped lookups (e.g. the current year's leave balance).
 * If the rule engine reports {@code valid == false}, a {@link BusinessException}
 * is raised with the reason as the i18n key — aborting the command before any
 * DB write happens.
 *
 * @since 7.3.0
 */
@Slf4j
@Component
@Order(750)
@RequiredArgsConstructor
public class PreActionsPhase implements CommandPhase {

    private static final String PLACEHOLDER_PREFIX = "${";
    private static final String PLACEHOLDER_SUFFIX = "}";
    private static final String SCOPE_PAYLOAD = "payload";
    private static final String SCOPE_CURRENT_RECORD = "currentRecord";
    /** Builtin clock scope: ${system.year} / ${system.month} / ${system.day} / ${system.date}. */
    private static final String SCOPE_SYSTEM = "system";
    private static final String RULE_RESULT_KEY_VALID = "valid";
    private static final String RULE_RESULT_KEY_REASON = "reason";
    private static final String FALLBACK_REASON_KEY = "bpm.rule.execution_failed";

    private final WorkflowCapabilityRegistry workflowCapabilities;
    private final DynamicDataService dynamicDataService;
    private final RecordSnapshotReader snapshotReader;

    @Override
    public String name() {
        return "pre_actions";
    }

    @Override
    @SuppressWarnings("unchecked")
    public void execute(CommandPipelineContext ctx) {
        Map<String, Object> execConfig = ctx.getExecConfig();
        if (execConfig == null) {
            return;
        }
        Object raw = execConfig.get("preActions");
        if (!(raw instanceof List<?> list) || list.isEmpty()) {
            return;
        }

        Map<String, Object> payload = ctx.getPayload() != null ? ctx.getPayload() : Map.of();
        Map<String, Object> currentRecord = ctx.getBeforeSnapshot();
        if (currentRecord == null) {
            currentRecord = loadTargetRecordSnapshot(ctx);
        }

        for (Object entry : list) {
            if (!(entry instanceof Map<?, ?> rawMap)) {
                continue;
            }
            Map<String, Object> action = (Map<String, Object>) rawMap;
            String type = String.valueOf(action.get("type"));

            if (PreActionConstants.TYPE_RUN_RULE.equals(type)) {
                executeRunRule(action, payload, currentRecord);
            } else {
                log.warn("Unknown preAction type: {}", type);
            }
        }
    }

    private Map<String, Object> loadTargetRecordSnapshot(CommandPipelineContext ctx) {
        if (ctx == null || ctx.getRequest() == null || ctx.getCommand() == null) {
            return null;
        }
        String targetRecordId = ctx.getRequest().getTargetRecordId();
        String modelCode = ctx.getCommand().getModelCode();
        if (!StringUtils.hasText(targetRecordId) || !StringUtils.hasText(modelCode)) {
            return null;
        }
        Map<String, Object> snapshot = snapshotReader.readRecordSnapshot(
                ctx.getTenantId(), modelCode, targetRecordId);
        if (snapshot != null) {
            ctx.setBeforeSnapshot(snapshot);
        }
        return snapshot;
    }

    @SuppressWarnings("unchecked")
    private void executeRunRule(Map<String, Object> action,
                                Map<String, Object> payload,
                                Map<String, Object> currentRecord) {
        String ruleCode = asString(action.get("ruleCode"));
        if (ruleCode == null) {
            throw new BusinessException("bpm.rule.rule_code_required");
        }

        // Resolve contextLookup first, building scope map for placeholders.
        Map<String, Map<String, Object>> lookupScope = new HashMap<>();
        Object lookups = action.get("contextLookup");
        if (lookups instanceof List<?> lookupList) {
            for (Object l : lookupList) {
                if (!(l instanceof Map<?, ?> rawLookup)) continue;
                Map<String, Object> lookup = (Map<String, Object>) rawLookup;
                String exposeAs = asString(lookup.get("exposeAs"));
                String modelCode = asString(lookup.get("modelCode"));
                if (exposeAs == null || modelCode == null) continue;

                Map<String, Object> scope = new HashMap<>();
                scope.put(SCOPE_PAYLOAD, payload);
                if (currentRecord != null) scope.put(SCOPE_CURRENT_RECORD, currentRecord);
                scope.put(SCOPE_SYSTEM, systemScope());

                List<QueryCondition> conditions =
                        resolveFilters((List<Map<String, Object>>) lookup.get("filters"), scope);
                DynamicQueryRequest request = DynamicQueryRequest.builder()
                        .pageNum(1).pageSize(1).recordsOnly(true).conditions(conditions).build();
                PaginationResult<Map<String, Object>> result = MetaContext.readRuleContext(
                        modelCode, () -> dynamicDataService.list(modelCode, request));
                if (result != null && result.getRecords() != null && !result.getRecords().isEmpty()) {
                    lookupScope.put(exposeAs, result.getRecords().get(0));
                } else {
                    lookupScope.put(exposeAs, Map.of());
                }
            }
        }

        // Build combined scope for facts resolution
        Map<String, Object> fullScope = new HashMap<>();
        fullScope.put(SCOPE_PAYLOAD, payload);
        if (currentRecord != null) {
            fullScope.put(SCOPE_CURRENT_RECORD, currentRecord);
        }
        fullScope.put(SCOPE_SYSTEM, systemScope());
        fullScope.putAll(lookupScope);

        Map<String, Object> factsTemplate = action.get("facts") instanceof Map
                ? (Map<String, Object>) action.get("facts")
                : new HashMap<>();
        Map<String, Object> facts = new HashMap<>();
        for (Map.Entry<String, Object> e : factsTemplate.entrySet()) {
            facts.put(e.getKey(), resolveValue(e.getValue(), fullScope));
        }

        Map<String, Object> ruleResult;
        try {
            ruleResult = workflowCapabilities.execute("rule.evaluate",
                    new WorkflowCapability.WorkflowRequest(null, null,
                            Map.of("ruleCode", ruleCode, "facts", facts))).payload();
        } catch (BusinessException be) {
            throw be;
        } catch (Exception e) {
            log.error("preAction bpm:run-rule failed: ruleCode={}, error={}",
                    ruleCode, e.getMessage(), e);
            throw new BusinessException(FALLBACK_REASON_KEY);
        }

        if (ruleResult != null && Boolean.FALSE.equals(ruleResult.get(RULE_RESULT_KEY_VALID))) {
            Object reason = ruleResult.get(RULE_RESULT_KEY_REASON);
            String message = reason == null ? FALLBACK_REASON_KEY : String.valueOf(reason);
            if (ruleResult.get("targetField") instanceof String field && !field.isBlank()
                    && payload != null && payload.containsKey(field)) {
                throw new com.auraboot.framework.exception.FieldRuleException(message, field);
            }
            throw new BusinessException(message);
        }
    }

    private List<QueryCondition> resolveFilters(List<Map<String, Object>> filters,
                                                 Map<String, Object> scope) {
        List<QueryCondition> conditions = new ArrayList<>();
        if (filters == null) return conditions;
        for (Map<String, Object> f : filters) {
            String field = asString(f.get("field"));
            String op = asString(f.get("op"));
            Object resolvedValue = resolveValue(f.get("value"), scope);
            if (field == null || op == null) continue;
            conditions.add(QueryCondition.builder()
                    .fieldName(field)
                    .operator(mapOperator(op))
                    .value(resolvedValue)
                    .build());
        }
        return conditions;
    }

    private QueryCondition.Operator mapOperator(String op) {
        return switch (op) {
            case "=", "EQ", "eq" -> QueryCondition.Operator.EQ;
            case "!=", "NEQ", "ne" -> QueryCondition.Operator.NE;
            case ">", "GT", "gt" -> QueryCondition.Operator.GT;
            case ">=", "GE", "gte" -> QueryCondition.Operator.GE;
            case "<", "LT", "lt" -> QueryCondition.Operator.LT;
            case "<=", "LE", "lte" -> QueryCondition.Operator.LE;
            case "IN", "in" -> QueryCondition.Operator.IN;
            case "LIKE", "like" -> QueryCondition.Operator.LIKE;
            default -> QueryCondition.Operator.EQ;
        };
    }

    /**
     * Resolve a value that may be a {@code "${scope.field}"} placeholder string.
     * Non-string values pass through unchanged.
     */
    /**
     * Builtin clock scope for {@code ${system.*}} placeholders. Exposed as
     * strings-free typed values (year/month/day as ints, date as ISO-8601)
     * so they bind directly against typed columns in query conditions.
     */
    private Map<String, Object> systemScope() {
        java.time.LocalDate today = java.time.LocalDate.now();
        Map<String, Object> system = new HashMap<>();
        system.put("year", today.getYear());
        system.put("month", today.getMonthValue());
        system.put("day", today.getDayOfMonth());
        system.put("date", today.toString());
        return system;
    }

    private Object resolveValue(Object raw, Map<String, Object> scope) {
        if (!(raw instanceof String s)) return raw;
        if (!(s.startsWith(PLACEHOLDER_PREFIX) && s.endsWith(PLACEHOLDER_SUFFIX))) return s;
        String expr = s.substring(PLACEHOLDER_PREFIX.length(), s.length() - PLACEHOLDER_SUFFIX.length()).trim();
        int dot = expr.indexOf('.');
        if (dot < 0) {
            return scope.get(expr);
        }
        String scopeKey = expr.substring(0, dot);
        String field = expr.substring(dot + 1);
        Object scopeObj = scope.get(scopeKey);
        return resolvePath(scopeObj, field);
    }

    private Object resolvePath(Object value, String path) {
        Object current = value;
        for (String part : path.split("\\.")) {
            current = resolvePathPart(current, part);
        }
        return current;
    }

    private Object resolvePathPart(Object value, String part) {
        if ("size".equals(part)) {
            return sizeOf(value);
        }
        if (value instanceof Map<?, ?> m) {
            return m.get(part);
        }
        return null;
    }

    private int sizeOf(Object value) {
        if (value == null) {
            return 0;
        }
        if (value instanceof Collection<?> collection) {
            return collection.size();
        }
        if (value instanceof Map<?, ?> map) {
            return map.size();
        }
        if (value.getClass().isArray()) {
            return Array.getLength(value);
        }
        if (value instanceof CharSequence sequence) {
            return sequence.toString().isBlank() ? 0 : 1;
        }
        return 1;
    }

    private String asString(Object v) {
        if (v == null) return null;
        String s = v.toString();
        return s.isBlank() ? null : s;
    }
}

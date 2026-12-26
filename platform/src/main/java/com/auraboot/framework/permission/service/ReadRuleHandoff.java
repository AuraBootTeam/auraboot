package com.auraboot.framework.permission.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.impl.DynamicDataQueryScope;
import com.auraboot.framework.decision.ast.Scope;
import com.auraboot.framework.decision.model.DecisionStatus;
import com.auraboot.framework.decision.rule.DecisionVersionPolicy;
import com.auraboot.framework.decision.rule.RuleConsumerBinding;
import com.auraboot.framework.decision.rule.RuleEvaluationContext;
import com.auraboot.framework.decision.rule.RuleEvaluationService;
import com.auraboot.framework.decision.rule.RuleEvaluationTrace;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Single-use trace from a record check to the matching grant's field check.
 * A read-only transaction owns at most one slot, scoped to the current detail call.
 */
public final class ReadRuleHandoff {
    private static final Object SLOT = new Object();
    private record Owner(Object detail, Long tenant, Long user, String userPid, Long member) {}
    private record Key(Long grant, String model, String permission, String pid,
                       RuleConsumerBinding binding, List<?> roles, List<Object> inputs) {}

    private Owner owner;
    private final Map<Key, RuleEvaluationTrace> pending = new HashMap<>();

    private ReadRuleHandoff() {}

    public static RuleEvaluationTrace evaluate(RuleEvaluationService rules, Long member, boolean projection,
                                                Long grant, String model, String permission, Object record,
                                                RuleConsumerBinding binding, RuleEvaluationContext context) {
        if (!SnapshotTransactionMemo.isActive() || DynamicDataQueryScope.detailIdentity() == null
                || !MetaContext.exists() || MetaContext.getCurrentTenantId() == null
                || MetaContext.getCurrentUserId() == null || member == null
                || !member.equals(MetaContext.getCurrentMemberId())) {
            return rules.evaluateDecisionBinding(binding.decisionBinding(), context);
        }
        Key key = key(grant, model, permission, record, binding, context);
        if (key == null) return rules.evaluateDecisionBinding(binding.decisionBinding(), context);

        // Memoize only the empty holder, never the I/O that produces the audit entry.
        var slot = SnapshotTransactionMemo.get(SLOT, ReadRuleHandoff::new);
        var current = new Owner(DynamicDataQueryScope.detailIdentity(), MetaContext.getCurrentTenantId(),
                MetaContext.getCurrentUserId(), MetaContext.getCurrentUserPid(), member);
        if (!current.equals(slot.owner)) {
            slot.pending.clear();
            slot.owner = current;
        }
        // A record can have several conditional grants. Never lend one role's result to another.
        RuleEvaluationTrace prior = slot.pending.remove(key);
        if (projection && prior != null) return prior;
        RuleEvaluationTrace result = rules.evaluateDecisionBinding(binding.decisionBinding(), context);
        if (!projection && result != null && !result.fallbackApplied()
                && result.errorCode() == null && result.errors().isEmpty() && result.unknownReasons().isEmpty()
                && result.traceId() != null && !result.traceId().isBlank() && result.decisionVersion() != null
                && (result.decisionStatus() == DecisionStatus.MATCHED || result.decisionStatus() == DecisionStatus.NOT_MATCHED)) {
            slot.pending.put(key, result);
        }
        return result;
    }

    private static Key key(Long grant, String model, String permission, Object record,
                           RuleConsumerBinding binding, RuleEvaluationContext context) {
        var decision = binding.decisionBinding();
        // Latest is stable in the same read-only repeatable-read snapshot. Routing,
        // time-based selection, extra metadata and complex values take the normal path.
        if (grant == null || model == null || permission == null || !(record instanceof Map<?, ?> row)
                || !(row.get("pid") instanceof String pid) || pid.isBlank()
                || (decision.versionPolicy() != DecisionVersionPolicy.LATEST_PUBLISHED
                    && decision.versionPolicy() != DecisionVersionPolicy.FIXED_VERSION)
                || decision.routingKeySource() != null || decision.tenantSegmentSource() != null
                || context.scopes().containsKey(Scope.META)
                || !model.equals(context.scopes().getOrDefault(Scope.RECORD, Map.of()).get("modelCode"))) return null;
        List<Object> inputs = new ArrayList<>();
        for (var mapping : decision.inputMappings()) {
            var path = context.resolvePath(mapping.source());
            Object value = path.value();
            if (!path.present() || !(value instanceof String || value instanceof Boolean
                    || value instanceof Integer || value instanceof Long || value instanceof java.math.BigDecimal)) return null;
            inputs.add(value);
        }
        Object roles = context.scopes().getOrDefault(Scope.ACTOR, Map.of()).get("roles");
        if (!(roles instanceof List<?> codes) || !codes.stream().allMatch(String.class::isInstance)) return null;
        return new Key(grant, model, permission, pid, binding, List.copyOf(codes), List.copyOf(inputs));
    }
}

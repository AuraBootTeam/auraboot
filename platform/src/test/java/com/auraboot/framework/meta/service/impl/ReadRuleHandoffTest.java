package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.decision.ast.Scope;
import com.auraboot.framework.decision.model.DecisionStatus;
import com.auraboot.framework.decision.rule.*;
import com.auraboot.framework.permission.service.ReadRuleHandoff;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.sql.Connection;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class ReadRuleHandoffTest {
    private final RuleEvaluationService rules = mock(RuleEvaluationService.class);
    private int calls;
    private Long member = 5L;
    private String model = "leave";
    private String pid = "one";
    private Object input = "alice";
    private List<String> roles = List.of("employee", "manager");
    private Integer version;
    private String failure = "";

    @BeforeEach
    void begin() {
        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(Connection.TRANSACTION_REPEATABLE_READ);
        actor(100L, 1L);
        when(rules.evaluateDecisionBinding(any(), any())).thenAnswer(invocation -> {
            calls++;
            return new RuleEvaluationTrace(failure.equals("missing") ? null : "id-" + calls,
                    "PERMISSION", "model.leave.read", "dynamicAbac", RuleBindingKind.DECISION_REF,
                    "applicant", 1, DecisionVersionPolicy.LATEST_PUBLISHED, null,
                    DecisionStatus.MATCHED, true, Map.of(), Map.of(), failure.equals("fallback"),
                    1, failure.equals("error") ? "ERROR" : null, List.of(),
                    failure.equals("unknown") ? List.of("unknown") : List.of(), List.of(), List.of());
        });
    }

    private void actor(Long tenant, Long user) {
        MetaContext.setContext(tenant, user, "user-" + user, "actor");
        MetaContext.setMemberId(member);
    }

    @AfterEach
    void finish() {
        try {
            for (var sync : TransactionSynchronizationManager.getSynchronizations()) {
                sync.afterCompletion(TransactionSynchronization.STATUS_COMMITTED);
            }
        } finally {
            TransactionSynchronizationManager.clear();
            MetaContext.clear();
        }
        assertThat(DynamicDataQueryScope.detailIdentity()).isNull();
    }

    private RuleEvaluationTrace evaluate(long grant, boolean projection) {
        var decision = new DecisionBinding("applicant", version == null ? DecisionVersionPolicy.LATEST_PUBLISHED
                : DecisionVersionPolicy.FIXED_VERSION, version, null, null,
                List.of(new DecisionBinding.InputMapping("applicant", RuleValueSource.field(Scope.RECORD, "data.applicant"))),
                null, null, null, null, true, null, null);
        var binding = new RuleConsumerBinding("PERMISSION", "model." + model + ".read", "dynamicAbac",
                RuleBindingKind.DECISION_REF, null, decision, true);
        var context = RuleEvaluationContext.of(Map.of(
                Scope.RECORD, Map.of("modelCode", model, "data", Map.of("applicant", input)),
                Scope.ACTOR, Map.of("memberId", member, "roles", roles)));
        return ReadRuleHandoff.evaluate(rules, member, projection, grant, model,
                binding.consumerCode(), Map.of("pid", pid), binding, context);
    }

    @Test
    void eachGrantSuppliesItsOwnTraceExactlyOnce() {
        try (var read = DynamicDataQueryScope.openDetail()) {
            var first = evaluate(11, false);
            var second = evaluate(12, false);
            assertThat(evaluate(12, true)).isSameAs(second);
            assertThat(evaluate(11, true)).isSameAs(first);
            assertThat(calls).isEqualTo(2);
            assertThat(evaluate(11, true)).isNotSameAs(first);
            assertThat(calls).isEqualTo(3);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"tenant", "user", "member", "roles", "pid", "model", "input", "version"})
    void differentAuthorizationInputsReevaluate(String change) {
        try (var read = DynamicDataQueryScope.openDetail()) {
            evaluate(11, false);
            switch (change) {
                case "tenant" -> actor(101L, 1L);
                case "user" -> actor(100L, 2L);
                case "member" -> { member = 6L; actor(100L, 1L); }
                case "roles" -> roles = List.of("employee");
                case "pid" -> pid = "two";
                case "model" -> model = "expense";
                case "input" -> input = "bob";
                case "version" -> version = 2;
                default -> throw new AssertionError(change);
            }
            evaluate(11, true);
            assertThat(calls).isEqualTo(2);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"fallback", "missing", "error", "unknown", "complex", "writable", "readCommitted"})
    void unsafeResultsOrScopesNeverSupplyATrace(String reason) {
        failure = reason;
        if (reason.equals("complex")) input = List.of("alice");
        if (reason.equals("writable")) TransactionSynchronizationManager.setCurrentTransactionReadOnly(false);
        if (reason.equals("readCommitted")) {
            TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(Connection.TRANSACTION_READ_COMMITTED);
        }
        try (var read = DynamicDataQueryScope.openDetail()) {
            evaluate(11, false);
            evaluate(11, true);
            assertThat(calls).isEqualTo(2);
        }
    }

    @Test
    void nestedAndSequentialReadsAreIndependentEvenWithinOneTransaction() {
        evaluate(11, false);
        evaluate(11, true);
        assertThat(calls).isEqualTo(2);
        try (var outer = DynamicDataQueryScope.openDetail()) {
            evaluate(11, false);
            try (var inner = DynamicDataQueryScope.openDetail()) {
                evaluate(11, true);
                evaluate(11, false);
            }
            evaluate(11, true);
            assertThat(calls).isEqualTo(6);
            evaluate(11, false);
            DynamicDataQueryScope.inFreshSnapshot(() -> {
                assertThat(DynamicDataQueryScope.detailIdentity()).isNull();
                return evaluate(11, true);
            });
        }
        try (var next = DynamicDataQueryScope.openDetail()) {
            evaluate(11, true);
            assertThat(calls).isEqualTo(9);
        }
    }
}

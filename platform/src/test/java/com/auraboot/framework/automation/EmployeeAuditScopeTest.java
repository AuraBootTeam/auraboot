package com.auraboot.framework.automation;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.automation.entity.Automation;
import com.auraboot.framework.automation.entity.AutomationAction;
import com.auraboot.framework.automation.entity.TriggerConfig;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;
import static org.assertj.core.api.Assertions.*;

class EmployeeAuditScopeTest {
    private final EmployeeAuditScope.Actor actor = new EmployeeAuditScope.Actor(1, 2, 3, "user", "emp", "delivery");
    private final Automation rule = new Automation();

    @BeforeEach void setup() {
        MetaContext.setContext(1L, 2L, "user", "bot");
        MetaContext.setMemberId(3L);
        rule.setTenantId(1L);
        rule.setEnabled(true);
        rule.setModelCode("task");
        rule.setTriggerType("on_record_create");
        rule.setTriggerConfig(TriggerConfig.builder().digitalEmployeeCode("delivery").build());
        rule.setActions(List.of(AutomationAction.builder().type("write_audit").build()));
    }

    @AfterEach void clear() {
        MetaContext.clear();
        assertThat(EmployeeAuditScope.current()).isNull();
    }

    @Test void bindsOneEmployeeToOneCommittedRecord() {
        assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
        EmployeeAuditScope.run((t,u) -> Optional.of(actor), actor, "task", "r", () -> {
            assertThat(EmployeeAuditScope.verify(rule, "r")).isTrue();
            assertThat(EmployeeAuditScope.matches(rule, "other")).isFalse();
            rule.setTenantId(2L);
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            rule.setTenantId(1L);
            rule.getTriggerConfig().setDigitalEmployeeCode("other");
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            rule.setTriggerConfig(null);
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
        });
        assertThat(EmployeeAuditScope.verify(rule, "r")).isFalse();
    }

    @Test void rejectsNonAuditOrVisualActions() {
        EmployeeAuditScope.run((t,u) -> Optional.of(actor), actor, "task", "r", () -> {
            rule.setFlowConfig(Map.of("nodes", List.of("node")));
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            rule.setFlowConfig(null);
            rule.getActions().get(0).setType("update_record");
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
        });
    }

    @Test void missingAuthorityStopsExecutionAndRestoresWorker() {
        assertThatThrownBy(() -> EmployeeAuditScope.run((t,u) -> Optional.empty(), actor, "task", "r",
                () -> EmployeeAuditScope.verify(rule, "r"))).isInstanceOf(AccessDeniedException.class);
        MetaContext.setMemberId(4L);
        assertThatThrownBy(() -> EmployeeAuditScope.run((t,u) -> Optional.of(actor), actor, "task", "r",
                () -> fail("wrong actor"))).isInstanceOf(AccessDeniedException.class);
    }

    @Test void onlyOrderedLiteralHandoffIsEligible() {
        var note = AutomationAction.builder().type("add_comment").sequence(0)
                .config(Map.of("content", "Ready for review")).build();
        var receipt = AutomationAction.builder().type("write_audit").sequence(1).build();
        rule.setActions(List.of(note, receipt));
        assertThat(EmployeeAuditScope.retryable(rule, new java.sql.SQLException("abort", "40001"))).isFalse();
        EmployeeAuditScope.run((t,u) -> Optional.of(actor), actor, "task", "r", () -> {
            assertThat(EmployeeAuditScope.verify(rule, "r")).isTrue();
            assertThat(EmployeeAuditScope.originalRecord("task")).isEqualTo("r");
            assertThatThrownBy(() -> EmployeeAuditScope.originalRecord("other")).isInstanceOf(AccessDeniedException.class);
            for (String state : List.of("40001", "40P01", "08006", "23505", "42501")) {
                var wrapped = new RuntimeException(new java.sql.SQLException("failure", state));
                assertThat(EmployeeAuditScope.retryable(rule, wrapped)).isEqualTo(state.startsWith("40"));
            }
            assertThat(EmployeeAuditScope.retryable(rule, new RuntimeException("40001"))).isFalse();
            rule.setActions(List.of(receipt, note));
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            rule.setActions(List.of(note, receipt));
            receipt.setContinueOnError(true);
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            receipt.setContinueOnError(false);
            note.setRetry(new AutomationAction.RetryConfig());
            assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            note.setRetry(null);
            for (String key : List.of("recordPid", "mentions", "modelCode")) {
                note.setConfig(Map.of("content", "Ready", key, "other"));
                assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            }
            for (String text : List.of(" ", "${record}", "@user", "<tag>", "X".repeat(241))) {
                note.setConfig(Map.of("content", text));
                assertThat(EmployeeAuditScope.matches(rule, "r")).isFalse();
            }
        });
    }
}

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
}

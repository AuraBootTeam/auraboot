package com.auraboot.framework.agent.identity;

import org.springframework.security.access.AccessDeniedException;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ScopedDigitalEmployeeSubjectTest {
    @Test
    void requiresExactScopedEmployeeAndRestoresHumanPath() {
        var subject = new ScopedDigitalEmployeeSubject();
        assertThat(subject.current(7L, 301L, 401L)).isEmpty();
        ExecutionPrincipal principal = new ExecutionPrincipal(
                7L,
                301L,
                401L,
                "USR_AGENT",
                "agent-sales",
                501L,
                "EMP_SALES",
                Initiator.human(101L, 201L, "web"),
                DelegationGrant.employeeAutonomous(),
                "sales_colleague",
                "AGENT_RELEASE_1",
                "DEPLOYMENT_1",
                "release-hash-1",
                "web",
                ExecutionPrincipal.Type.DIGITAL_EMPLOYEE,
                Set.of(11L, 12L));

        ExecutionPrincipalContext.callAs(principal, () -> {
            var binding = subject.current(7L, 301L, 401L).orElseThrow();
            assertThat(binding.employeeId()).isEqualTo(501L);
            assertThat(binding.agentCode()).isEqualTo("sales_colleague");
            assertThatThrownBy(() -> subject.current(8L, 301L, 401L)).isInstanceOf(AccessDeniedException.class);
            assertThatThrownBy(() -> subject.current(7L, 101L, 401L)).isInstanceOf(AccessDeniedException.class);
            assertThatThrownBy(() -> subject.current(7L, 301L, 201L)).isInstanceOf(AccessDeniedException.class);
            return true;
        });
        assertThat(subject.current(7L, 301L, 401L)).isEmpty();
    }
}

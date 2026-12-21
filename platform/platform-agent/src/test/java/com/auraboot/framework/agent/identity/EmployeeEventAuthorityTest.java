package com.auraboot.framework.agent.identity;

import org.springframework.security.access.AccessDeniedException;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

class EmployeeEventAuthorityTest {
    @Test void rechecksTheOriginalDeploymentAndRestoresContext() {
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

        var resolver = org.mockito.Mockito.mock(ExecutionPrincipalResolver.class);
        var authority = new EmployeeEventAuthority(resolver);
        var request = new ExecutionPrincipalResolver.ResolveRequest(7L, 101L, 201L, "sales_colleague", "web", principal.initiator());
        org.mockito.Mockito.when(resolver.resolve(request)).thenReturn(principal).thenReturn(null);
        ExecutionPrincipalContext.runAs(principal, () -> {
            assertThat(authority.verified(7L, 301L).orElseThrow().member()).isEqualTo(401L);
            assertThatThrownBy(() -> authority.verified(7L, 301L)).isInstanceOf(AccessDeniedException.class);
            assertThatThrownBy(() -> authority.verified(8L, 301L)).isInstanceOf(AccessDeniedException.class);
            assertThatThrownBy(() -> authority.verified(7L, 101L)).isInstanceOf(AccessDeniedException.class);
        });
        assertThat(authority.verified(7L, 301L)).isEmpty();
    }
}

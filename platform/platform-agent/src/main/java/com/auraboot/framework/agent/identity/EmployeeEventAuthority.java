package com.auraboot.framework.agent.identity;

import com.auraboot.framework.automation.EmployeeAuditScope;
import com.auraboot.framework.automation.EmployeeAuditScope.Actor;
import java.util.Objects;
import java.util.Optional;
import org.springframework.context.annotation.Lazy;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;

/** A committed event may outlive the membership, roles or deployed release of its originating turn. */
@Component
public final class EmployeeEventAuthority implements EmployeeAuditScope.Authority {
    private final ExecutionPrincipalResolver resolver;

    public EmployeeEventAuthority(@Lazy ExecutionPrincipalResolver resolver) {
        this.resolver = resolver;
    }

    @Override
    public Optional<Actor> verified(Long tenant, Long user) {
        return ExecutionPrincipalContext.current().filter(ExecutionPrincipal::digitalEmployee).map(original -> {
            if (!Objects.equals(tenant, original.tenantId()) || !Objects.equals(user, original.actorUserId()))
                throw new AccessDeniedException("Employee event actor mismatch");
            var origin = original.initiator();
            var live = resolver.resolve(new ExecutionPrincipalResolver.ResolveRequest(
                    tenant, origin.userId(), origin.memberId(), original.agentCode(), original.channel(), origin));
            if (!original.equals(live)) throw new AccessDeniedException("Employee event authority changed");
            return new Actor(tenant, user, live.actorMemberId(), live.actorUserPid(),
                    live.actorEmployeePid(), live.agentCode());
        });
    }
}

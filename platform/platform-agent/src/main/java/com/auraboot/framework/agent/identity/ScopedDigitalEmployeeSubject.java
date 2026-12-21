package com.auraboot.framework.agent.identity;

import com.auraboot.framework.permission.service.DigitalEmployeeSubject;
import java.util.Objects;
import java.util.Optional;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;

@Component
public final class ScopedDigitalEmployeeSubject implements DigitalEmployeeSubject {
    @Override
    public Optional<Binding> current(Long tenant, Long user, Long member) {
        return ExecutionPrincipalContext.current().filter(ExecutionPrincipal::digitalEmployee).map(actor -> {
            if (!Objects.equals(tenant, actor.tenantId()) || !Objects.equals(user, actor.actorUserId())
                    || !Objects.equals(member, actor.actorMemberId())
                    || actor.actorEmployeeId() == null || actor.actorEmployeeId() <= 0) {
                throw new AccessDeniedException("Digital employee identity does not match the business actor");
            }
            return new Binding(actor.actorEmployeeId(), actor.agentCode());
        });
    }
}

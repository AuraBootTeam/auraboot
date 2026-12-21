package com.auraboot.framework.permission.service;

import java.util.Optional;

/** Optional bridge to an already resolved, scoped digital employee turn. Never derived from request data. */
public interface DigitalEmployeeSubject {
    record Binding(long employeeId, String agentCode) {}
    Optional<Binding> current(Long tenant, Long user, Long member);
}

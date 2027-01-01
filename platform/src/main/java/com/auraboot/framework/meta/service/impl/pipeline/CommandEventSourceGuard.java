package com.auraboot.framework.meta.service.impl.pipeline;

/** A synchronous listener can reject new work if its command transaction cannot support delivery. */
@FunctionalInterface
public interface CommandEventSourceGuard {
    void requireReady(Long tenantId, String commandCode);
}

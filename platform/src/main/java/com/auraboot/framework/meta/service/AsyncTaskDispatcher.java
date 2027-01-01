package com.auraboot.framework.meta.service;

/** Wake-up hint for a persisted task. The queue remains authoritative. */
@FunctionalInterface
public interface AsyncTaskDispatcher {
    void signal(Long tenantId, Long taskId);
}

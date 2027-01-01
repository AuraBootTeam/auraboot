package com.auraboot.framework.scheduler.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskMapper;
import com.auraboot.framework.scheduler.service.SchedulerEngine;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.concurrent.Executor;

/** Notify by immutable identity only. Never retain a request's mutable entity as a deferred callback. */
@Component
@Slf4j
public class ScheduleChangeListener {
    private final ScheduledTaskMapper mapper;
    private final SchedulerEngine engine;
    private final Executor executor;

    public ScheduleChangeListener(ScheduledTaskMapper mapper, SchedulerEngine engine,
                                  @Qualifier("taskExecutor") Executor executor) {
        this.mapper = mapper;
        this.engine = engine;
        this.executor = executor;
    }

    void changed(String pid) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()
                || !TransactionSynchronizationManager.isSynchronizationActive())
            throw new IllegalStateException("Schedule definition change requires a transaction");
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() {
                try {
                    executor.execute(() -> refresh(pid));
                } catch (RuntimeException failed) {
                    log.error("Schedule refresh submission failed for {}, reload required", pid, failed);
                }
            }
        });
    }

    private void refresh(String pid) {
        // The shared executor may fall back to CallerRuns. Never read the completing session's cache.
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            log.error("Schedule refresh saturated for {}, reload required", pid);
            return;
        }
        try {
            synchronized (engine) {
                MetaContext.runWithoutTenantFilter(() -> {
                    var current = mapper.findByPid(pid);
                    if (current != null && Boolean.TRUE.equals(current.getEnabled())) engine.scheduleTask(current);
                    else engine.unscheduleTask(pid);
                });
            }
        } catch (RuntimeException failed) {
            log.error("Schedule refresh failed for {}, reload required", pid, failed);
        }
    }
}

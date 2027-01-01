package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Publish prepared domain results and queue completion atomically, ordered against cancellation. */
@Service
@RequiredArgsConstructor
public class AsyncTaskCompletionService {
    static final class PublicationRejected extends RuntimeException {
        PublicationRejected(RuntimeException failure) { super(failure.getMessage(), failure); }
    }

    private final AsyncTaskMapper tasks;
    @Transactional(timeout=8,rollbackFor=Exception.class)
    public boolean complete(AsyncTask task,Runnable action) {
        if (!org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("Publication requires the transaction proxy");
        var claim = AsyncTaskExecutionContext.require();
        if (!claim.taskId().equals(task.getId()) || !claim.tenantId().equals(task.getTenantId())
                || !claim.token().equals(task.getExecutionToken()) || !claim.taskCode().equals(task.getTaskCode())
                || !java.util.Objects.equals(claim.createdBy(), task.getCreatedBy()))
            throw new IllegalStateException("Publication identity changed");
        Long owned=MetaContext.runWithoutTenantFilter(()->tasks.lockOwnedExecution(task.getId(),task.getTenantId(),task.getExecutionToken()));
        if(owned==null) return false;
        try {
            action.run();
        } catch (RuntimeException rejected) {
            throw new PublicationRejected(rejected);
        }
        AsyncTaskExecutionContext.require();
        if(MetaContext.runWithoutTenantFilter(()->tasks.finishOwned(task))!=1)
            throw new CannotAcquireLockException("Async execution lease expired before publishing the domain result");
        return true;
    }
}

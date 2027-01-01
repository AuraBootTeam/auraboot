package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.service.AsyncTaskDispatcher;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

/** Resolve the async proxy after commit, never the unproxied target. */
@Component
record LocalAsyncTaskDispatcher(ObjectProvider<AsyncTaskServiceImpl> worker) implements AsyncTaskDispatcher {
    @Override public void signal(Long tenantId, Long taskId) {
        worker.getObject().executeTaskAsync(taskId, tenantId);
    }
}

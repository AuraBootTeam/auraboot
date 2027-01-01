package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UlidGenerator;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.meta.service.AsyncTaskDispatcher;
import com.auraboot.framework.runtime.RuntimeIdentity;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;

/**
 * Trusted domain submissions only. No public request binding, executor lookup or retry authority.
 * The host supplies an immutable catalog, performs live admission and enrolls work in the same transaction.
 */
@Slf4j
public final class AsyncTaskSubmissionCatalog {
    public record Definition(String type,String contract,Consumer<AsyncTaskSubmitRequest> validate) {
        public Definition {
            if(type.isBlank() || contract.isBlank()) throw new IllegalArgumentException("Missing task contract");
            Objects.requireNonNull(validate);
        }
    }

    private final Map<String,Definition> definitions;
    private final AsyncTaskMapper mapper;
    private final AsyncTaskDispatcher wake;

    public AsyncTaskSubmissionCatalog(RuntimeIdentity identity,Collection<Definition> entries,
                                      AsyncTaskMapper mapper,AsyncTaskDispatcher wake) {
        if(identity.topology()!=RuntimeIdentity.Topology.CLUSTER || !identity.roles().contains(RuntimeIdentity.Role.API))
            throw new IllegalArgumentException("Cluster API role required");
        var catalog=new HashMap<String,Definition>();
        for(var entry:entries) {
            if(catalog.putIfAbsent(entry.type(),entry)!=null)
                throw new IllegalArgumentException("Duplicate submission type");
        }
        definitions=Map.copyOf(catalog);
        this.mapper=Objects.requireNonNull(mapper);
        this.wake=Objects.requireNonNull(wake);
    }

    public AsyncTask enqueue(String contract,AsyncTaskSubmitRequest request,long tenant,long actor) {
        if(tenant<=0 || actor<=0 || !Objects.equals(MetaContext.getCurrentTenantId(),tenant)
                || !Objects.equals(MetaContext.getCurrentUserId(),actor))
            throw new AccessDeniedException("Authenticated task owner required");
        if(!TransactionSynchronizationManager.isActualTransactionActive()
                || !TransactionSynchronizationManager.isSynchronizationActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly())
            throw new IllegalStateException("Writable synchronized submission transaction required");
        var entry=definitions.get(request.getTaskType());
        if(entry==null || !entry.contract().equals(contract))
            throw new IllegalArgumentException("Unsupported submission contract");
        entry.validate().accept(request);
        if(!entry.type().equals(request.getTaskType()))
            throw new IllegalStateException("Submission type changed");
        return persist(mapper,wake,request,tenant,actor,UlidGenerator.generate());
    }

    static AsyncTask persist(AsyncTaskMapper asyncTaskMapper,AsyncTaskDispatcher dispatcher,
                             AsyncTaskSubmitRequest request,Long tenantId,Long userId,String code) {
        // Create task record
        AsyncTask task = new AsyncTask();
        task.setTenantId(tenantId);
        task.setTaskCode(code);
        task.setTaskType(request.getTaskType());
        task.setTaskName(request.getTaskName());
        task.setStatus(AsyncTask.STATUS_PENDING);
        task.setPriority(request.getPriority() != null ? request.getPriority() : 5);
        task.setProgress(0);
        task.setInputParams(request.getInputParams());
        task.setRetryCount(0);
        task.setMaxRetries(request.getMaxRetries() != null ? request.getMaxRetries() : 3);
        task.setCreatedBy(userId);
        task.setCreatedAt(Instant.now());
        task.setTimeoutSeconds(request.getTimeoutSeconds() != null ? request.getTimeoutSeconds() : 3600);

        if (asyncTaskMapper.insert(task) != 1 || task.getId() == null)
            throw new IllegalStateException("Task submission was not persisted");

        log.info("Async task submitted: code={}, type={}, name={}",
                task.getTaskCode(), task.getTaskType(), task.getTaskName());

        signal(dispatcher,task.getId(),tenantId);
        return task;
    }

    static void signal(AsyncTaskDispatcher dispatcher,Long taskId,Long tenantId) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    dispatcher.signal(tenantId, taskId);
                }
            });
        } else {
            dispatcher.signal(tenantId, taskId);
        }
    }
}

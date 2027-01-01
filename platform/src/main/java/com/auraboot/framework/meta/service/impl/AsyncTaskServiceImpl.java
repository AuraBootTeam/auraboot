package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.runtime.LocalRuntime;
import com.auraboot.framework.runtime.RuntimeLifecycle;
import static com.auraboot.framework.runtime.RuntimeAdmission.Capability.ASYNC_TASK;
import static com.auraboot.framework.runtime.RuntimeAdmission.Intent.START_NEW;
import static com.auraboot.framework.runtime.RuntimeAdmission.Intent.MAINTAIN_OWNED;
import com.auraboot.framework.common.util.UlidGenerator;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.AsyncTaskDTO;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.exception.MetaServiceException;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.meta.service.AsyncTaskExecutor;
import com.auraboot.framework.meta.service.AsyncTaskFailureClassifier;
import com.auraboot.framework.meta.service.AsyncTaskResult;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.annotation.PostConstruct;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.UUID;

/**
 * Core async task service.
 * Manages the lifecycle of background tasks: submit, execute, track, cancel, cleanup.
 *
 * <p>Task executors are auto-discovered from the Spring context and registered
 * by their {@code getTaskType()} value.</p>
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class AsyncTaskServiceImpl {
    @org.springframework.beans.factory.annotation.Autowired
    private RuntimeLifecycle runtime = new LocalRuntime();

    private final AsyncTaskMapper asyncTaskMapper;
    private final List<AsyncTaskExecutor> executors;

    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.meta.service.AsyncTaskDispatcher dispatcher;

    @org.springframework.beans.factory.annotation.Autowired
    private AsyncTaskCompletionService completions;

    /** Registered executors keyed by task type */
    private final Map<String, AsyncTaskExecutor> executorRegistry = new ConcurrentHashMap<>();

    private enum Signal { ACTIVE, LEASE_UNKNOWN, LEASE_LOST, CANCEL_REQUESTED, STOP_REQUESTED, EXITED }

    private static final class Execution {
        final Long id, tenant;
        final String token;
        final Thread worker = Thread.currentThread();
        volatile Signal signal = Signal.ACTIVE;

        Execution(Long id, Long tenant, String token) {
            this.id = id;
            this.tenant = tenant;
            this.token = token;
        }

        synchronized void stop(Signal reason) {
            if (signal != Signal.ACTIVE) return;
            signal = reason;
            worker.interrupt();
        }

        boolean stopped() {
            if (worker.isInterrupted()) stop(Signal.STOP_REQUESTED);
            return signal != Signal.ACTIVE;
        }

        synchronized void exit() { signal = Signal.EXITED; }
    }

    private boolean clustered() {
        return runtime.identity().topology() == com.auraboot.framework.runtime.RuntimeIdentity.Topology.CLUSTER;
    }

    private final ConcurrentHashMap<String, Execution> executions = new ConcurrentHashMap<>();

    private record Unstarted(Long taskId, Long tenantId, RuntimeLifecycle.Reservation permit) {}
    private final Map<String, Unstarted> unresolved = new ConcurrentHashMap<>();

    @Scheduled(fixedDelay = 15000, initialDelay = 15000, scheduler = "asyncTaskLeaseScheduler")
    public void renewExecutionLeases() {
        if (!runtime.evaluate(ASYNC_TASK, MAINTAIN_OWNED).allowed()) return;
        // @Scheduled threads have no propagated MetaContext (only @Async executors
        // carry TenantAwareTaskDecorator) — explicit scope (tenant-exemption W3).
        MetaContext.runWithoutTenantFilter(() -> {
            for (Execution execution : executions.values()) {
                if (execution.signal != Signal.ACTIVE) continue;
                try {
                    if (asyncTaskMapper.renewLease(execution.id, execution.tenant, execution.token) != 1)
                        execution.stop(Signal.LEASE_LOST);
                } catch (RuntimeException unavailable) {
                    execution.stop(Signal.LEASE_UNKNOWN);
                    log.warn("Async lease outcome unknown: id={}", execution.id);
                }
            }
            unresolved.forEach((token, pending) -> {
                try {
                    asyncTaskMapper.probeClaim(pending.taskId(), pending.tenantId());
                    asyncTaskMapper.releaseUnstarted(pending.taskId(), pending.tenantId(), token);
                    if (unresolved.remove(token, pending)) pending.permit().resolve();
                } catch (RuntimeException unavailable) {
                    log.warn("Unstarted task needs reconciliation: id={}", pending.taskId(), unavailable);
                }
            });
        });
    }

    @PostConstruct
    public void init() {
        for (AsyncTaskExecutor executor : executors) {
            String type = executor.getTaskType();
            if (type == null || type.isBlank() || executorRegistry.putIfAbsent(type, executor) != null) {
                throw new IllegalStateException("Invalid or duplicate async executor: " + type);
            }
            log.info("Registered async task executor: type={}, class={}",
                    executor.getTaskType(), executor.getClass().getSimpleName());
        }
        log.info("Async task framework initialized with {} executor(s)", executorRegistry.size());
    }

    @org.springframework.scheduling.annotation.Scheduled(fixedDelay = 5000, initialDelay = 30000)
    public void recoverResumablePendingTasks() {
        if (clustered() || !runtime.evaluate(ASYNC_TASK, START_NEW).allowed()) return;
        // @Scheduled thread: explicit scope (tenant-exemption W3). Re-dispatch goes
        // through the @Async proxy so the executor's decorator re-propagates tenant.
        MetaContext.runWithoutTenantFilter(() -> {
            asyncTaskMapper.requeueExpiredResumableTasks();
            asyncTaskMapper.failExpiredTasks();
            for (AsyncTask task : asyncTaskMapper.findResumablePendingTasks(100)) {
                dispatcher.signal(task.getTenantId(), task.getId());
            }
        });
    }

    // ==================== Public API ====================

    /**
     * Submit a new async task.
     *
     * @param request    task submission request
     * @param tenantId   current tenant ID
     * @param userId     current user ID
     * @return DTO with the task code for tracking
     */
    public AsyncTaskDTO submitPublicTask(AsyncTaskSubmitRequest request, Long tenantId, Long userId) {
        AsyncTaskExecutor executor=executorRegistry.get(request.getTaskType());
        if(tenantId==null || userId==null || !java.util.Objects.equals(tenantId,MetaContext.getCurrentTenantId())
                || !java.util.Objects.equals(userId,MetaContext.getCurrentUserId())
                || executor==null || !executor.supportsPublicSubmission()) {
            throw new org.springframework.security.access.AccessDeniedException("Submit background work through an authorized business command");
        }
        return submitTask(request,tenantId,userId);
    }

    public AsyncTaskDTO getOwnedTask(String taskCode) {
        return toDTO(requireOwnedTask(taskCode));
    }

    public void requireCurrentOwner(String taskCode) {
        requireOwnedTask(taskCode);
    }

    private AsyncTask requireOwnedTask(String taskCode) {
        AsyncTask task=asyncTaskMapper.findByTaskCode(taskCode);
        if(MetaContext.getCurrentTenantId()==null || MetaContext.getCurrentUserId()==null || task==null
                || !java.util.Objects.equals(task.getTenantId(),MetaContext.getCurrentTenantId())
                || !java.util.Objects.equals(task.getCreatedBy(),MetaContext.getCurrentUserId())) {
            throw new org.springframework.security.access.AccessDeniedException("Async task is unavailable to the current owner");
        }
        return task;
    }

    public AsyncTaskDTO submitTask(AsyncTaskSubmitRequest request, Long tenantId, Long userId) {
        return insertTask(request,tenantId,userId,UlidGenerator.generate());
    }

    /** The checkpoint already holds the parent row until the enclosing transaction ends. */
    @org.springframework.transaction.annotation.Transactional(
            propagation=org.springframework.transaction.annotation.Propagation.MANDATORY)
    public String submitCheckpointChild(AsyncTaskSubmitRequest request, String operation, String revision,
                                         AsyncTaskExecutionContext.Checkpoint scope) {
        var parent = scope.requireParent();
        if (!CommandHandlerAsyncTaskExecutor.TASK_TYPE.equals(request.getTaskType())
                || !(request.getInputParams() instanceof com.fasterxml.jackson.databind.node.ObjectNode input)
                || operation == null || !operation.matches("[A-Za-z0-9._:-]{1,128}")
                || revision == null || !revision.matches("[A-Za-z0-9._:-]{1,128}")
                || input.path("tenantId").asLong()!=parent.tenantId()
                || input.path("userId").asLong()!=parent.createdBy())
            throw new IllegalArgumentException("Invalid child command binding");
        input.putObject("checkpointParent").put("taskCode",parent.taskCode())
                .put("operation",operation).put("revision",revision);
        // The existing tenant/task_code constraint is the uniqueness barrier. Compare
        // the entire persisted JSONB including the source key even on a digest match.
        String code;
        try {
            byte[] key = (parent.tenantId()+"\n"+parent.taskCode()+"\n"+operation).getBytes(java.nio.charset.StandardCharsets.UTF_8);
            code = "ck1-" + java.util.HexFormat.of().formatHex(
                    java.security.MessageDigest.getInstance("SHA-256").digest(key));
        } catch (java.security.NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
        var same = asyncTaskMapper.matchesChild(parent.tenantId(),parent.createdBy(),code,input);
        if (Boolean.FALSE.equals(same)) throw new IllegalStateException("Child operation conflicts with its original input");
        if (same == null) {
            if (asyncTaskMapper.archived(parent.tenantId(),code))
                throw new IllegalStateException("Child operation already archived");
            insertTask(request,parent.tenantId(),parent.createdBy(),code);
        }
        return code;
    }

    private AsyncTaskDTO insertTask(AsyncTaskSubmitRequest request, Long tenantId, Long userId, String code) {
        // Validate executor exists
        if (!executorRegistry.containsKey(request.getTaskType())) {
            throw new MetaServiceException("No executor registered for task type: " + request.getTaskType());
        }

        return toDTO(AsyncTaskSubmissionCatalog.persist(asyncTaskMapper,dispatcher,request,tenantId,userId,code));
    }

    /**
     * Get a single task by its task code.
     */
    public AsyncTaskDTO getTask(String taskCode) {
        AsyncTask task = asyncTaskMapper.findByTaskCode(taskCode);
        if (task == null) {
            throw new MetaServiceException("Async task not found: " + taskCode);
        }
        return toDTO(task);
    }

    /**
     * List tasks with filtering and pagination, scoped to the caller's own tasks.
     *
     * <p>{@code ab_async_task} is registered in {@code MybatisPlusConfig.ignoreTable} (pool
     * threads have no MetaContext), so the tenant/user line interceptor does NOT auto-filter it.
     * Both {@code tenant_id} and {@code created_by} must be applied explicitly here — otherwise
     * any tenant member could enumerate every other member's async tasks.
     */
    public IPage<AsyncTaskDTO> listTasks(Long tenantId, Long userId, String status, String taskType,
                                          int pageNum, int pageSize) {
        LambdaQueryWrapper<AsyncTask> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(AsyncTask::getTenantId, tenantId);
        wrapper.eq(AsyncTask::getCreatedBy, userId);
        if (status != null && !status.isBlank()) {
            wrapper.eq(AsyncTask::getStatus, status);
        }
        if (taskType != null && !taskType.isBlank()) {
            wrapper.eq(AsyncTask::getTaskType, taskType);
        }
        wrapper.orderByDesc(AsyncTask::getCreatedAt);

        Page<AsyncTask> page = new Page<>(pageNum, pageSize);
        IPage<AsyncTask> result = asyncTaskMapper.selectPage(page, wrapper);

        return result.convert(this::toDTO);
    }

    /**
     * Cancel a pending or running task.
     */
    public AsyncTaskDTO cancelTask(String taskCode) {
        if (clustered()) throw new MetaServiceException("Managed task mutation is disabled");
        AsyncTask task = asyncTaskMapper.findByTaskCode(taskCode);
        if (task == null) {
            throw new MetaServiceException("Async task not found: " + taskCode);
        }
        if (!task.isCancellable()) {
            throw new MetaServiceException("Task cannot be cancelled in status: " + task.getStatus());
        }

        String expectedToken = task.getExecutionToken();
        if (asyncTaskMapper.cancelActive(task.getId(), task.getTenantId(), task.getStatus(), expectedToken) != 1) {
            throw new MetaServiceException("Task changed before cancellation: " + taskCode);
        }
        task.setStatus(AsyncTask.STATUS_CANCELLED);
        task.setCancelledAt(Instant.now());

        if (expectedToken != null) {
            Runnable notifyOwner = () -> {
                Execution owner = executions.get(expectedToken);
                if (owner != null && owner.id.equals(task.getId()) && owner.tenant.equals(task.getTenantId()))
                    owner.stop(Signal.CANCEL_REQUESTED);
            };
            if (TransactionSynchronizationManager.isSynchronizationActive()) {
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override public void afterCommit() { notifyOwner.run(); }
                });
            } else if (!TransactionSynchronizationManager.isActualTransactionActive()) notifyOwner.run();
        }

        log.info("Async task cancelled: code={}", taskCode);
        return toDTO(task);
    }

    /**
     * Delete a completed/failed/cancelled task record.
     */
    public void deleteTask(String taskCode) {
        if (clustered()) throw new MetaServiceException("Managed task mutation is disabled");
        // Reachable pre-context via the plugin-import accessor during bootstrap —
        // explicit scope (tenant-exemption W3, found by the W5 real-stack gate).
        MetaContext.runWithoutTenantFilter(() -> {
            AsyncTask task = asyncTaskMapper.findByTaskCode(taskCode);
            if (task == null) {
                throw new MetaServiceException("Async task not found: " + taskCode);
            }
            if (!task.isTerminal()) {
                throw new MetaServiceException("Only terminal tasks can be deleted (current: " + task.getStatus() + ")");
            }
            // A domain export still derives failed/cancelled status from this owner-bound queue row.
            if (DomainExportTaskService.TASK_TYPE.equals(task.getTaskType())
                    && (task.getCreatedAt() == null || Instant.now().isBefore(
                            task.getCreatedAt().plus(DomainExportTaskService.ARTIFACT_RETENTION)))) {
                throw com.auraboot.framework.exception.BusinessException.i18n("export.domain_task_retained");
            }
            if (asyncTaskMapper.deleteUnprotected(task.getId(),task.getTenantId(),taskCode)!=1)
                throw new MetaServiceException("Task changed or checkpoint evidence is retained");
            log.info("Async task deleted: code={}", taskCode);
        });
    }

    // ==================== Async Execution ====================

    /**
     * Trigger async execution of a persisted task.
     *
     * <p>When called inside an active transaction (e.g. the command pipeline's
     * HandlerPhase), the task row is not yet committed. Kicking off the @Async
     * executor immediately would make its {@code selectById} — running on a
     * separate connection — read null ("Task not found"), leaving the task stuck
     * in {@code pending}. We therefore defer the kickoff to after-commit so the
     * row is visible. Outside a transaction (e.g. retry from the @Async thread,
     * or a direct REST submit with no surrounding tx) we trigger immediately.</p>
     */
    private void triggerExecution(Long taskId, Long tenantId) {
        AsyncTaskSubmissionCatalog.signal(dispatcher,taskId,tenantId);
    }

    /**
     * Execute a task asynchronously in the thread pool.
     * Note: tenantId is captured at submission time as an execution fence; the
     * asyncTaskExecutor also propagates MetaContext via TenantAwareTaskDecorator.
     */
    @Async("asyncTaskExecutor")
    public void executeTaskAsync(Long taskId, Long tenantId) {
        if (clustered()) return;
        // The trusted registry lookup can run after restart with no caller identity.
        // Verify the persisted tenant before claiming or exposing the job to an executor.
        AsyncTask task = MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.selectById(taskId));
        if (task == null || !java.util.Objects.equals(tenantId, task.getTenantId())) {
            log.warn("Task not found for execution: taskId={}", taskId);
            return;
        }

        // CallerRunsPolicy may dispatch from afterCommit before the caller transaction is cleaned up.
        // Durable host tasks stay pending for recovery instead of joining that completed transaction.
        if (TransactionSynchronizationManager.isActualTransactionActive()
                && java.util.Set.of("command-handler","domain-export").contains(task.getTaskType())
                && task.getInputParams()!=null && task.getInputParams().path("resumeOnRestart").asBoolean(false)) {
            log.info("Deferring durable task until caller transaction cleanup: code={}",task.getTaskCode());
            return;
        }

        // Skip if already cancelled before execution started
        if (AsyncTask.STATUS_CANCELLED.equals(task.getStatus())) {
            log.info("Task already cancelled, skipping execution: code={}", task.getTaskCode());
            return;
        }

        var reserved = runtime.reserve(ASYNC_TASK);
        if (reserved.isEmpty()) return;
        try (var permit = reserved.get()) {
            claimAndExecute(task, tenantId, permit);
        }
    }

    private void claimAndExecute(AsyncTask candidate, Long tenantId, RuntimeLifecycle.Reservation permit) {
        Long taskId = candidate.getId();
        AsyncTask task;
        // Claim once even if after-commit dispatch and recovery race.
        String token = UUID.randomUUID().toString();
        try {
            if (MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.claimPending(taskId, tenantId, token)) != 1) return;
            task = MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.selectById(taskId));
            if (task == null || !tenantId.equals(task.getTenantId()) || !token.equals(task.getExecutionToken())
                    || !AsyncTask.STATUS_RUNNING.equals(task.getStatus())
                    || MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.liveExecution(taskId, tenantId, token)) == null
                    || !permit.start()) {
                MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.releaseUnstarted(taskId, tenantId, token));
                return;
            }
        } catch (RuntimeException uncertain) {
            permit.unknown();
            unresolved.put(token, new Unstarted(taskId, tenantId, permit));
            throw uncertain;
        }
        Execution execution = new Execution(taskId, tenantId, token);
        executions.put(token, execution);
        boolean publishing = false;

        try {
            AsyncTaskExecutor executor = executorRegistry.get(task.getTaskType());
            if (executor == null) {
                failTask(task, "No executor registered for task type: " + task.getTaskType());
                return;
            }
            // Create a progress callback that persists to DB
            AsyncTaskExecutor.ProgressCallback callback = (percentage, message) -> {
                if (execution.stopped() || MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.updateOwnedProgress(task.getId(), tenantId, token,
                        Math.max(0, Math.min(percentage, 99)), message)) != 1) {
                    throw new IllegalStateException("Async task execution lease is no longer owned");
                }
            };

            // Execute with timeout awareness
            AsyncTaskResult result;
            var identity=new AsyncTaskExecutionContext.Snapshot(task.getId(),task.getTaskCode(),task.getTenantId(),task.getCreatedBy(),token);
            try (var scope = AsyncTaskExecutionContext.enter(identity, execution::stopped, task.getInputParams(), asyncTaskMapper)) {
                result = executor.execute(task.getInputParams(), callback);
            }

            if (execution.stopped()) return;

            if (result.isSuccess()) {
                publishing = true;
                task.setStatus(AsyncTask.STATUS_COMPLETED);
                task.setProgress(100);
                task.setProgressMessage("Completed");
                task.setResultData(result.getData());
                task.setCompletedAt(Instant.now());
                if(result.getTransactionalCompletion()!=null) {
                    try(var scope=AsyncTaskExecutionContext.enter(identity, execution::stopped, task.getInputParams(), null)) {
                        if(!completions.complete(task,result.getTransactionalCompletion())) return;
                    }
                } else if (finishOwnedTask(task) != 1) return;
                log.info("Async task completed: code={}, type={}", task.getTaskCode(), task.getTaskType());
            } else {
                handleFailure(task, result.getErrorMessage(), result.isRetryable());
            }

        } catch (Exception e) {
            if (execution.stopped()) return;
            if (publishing && !(e instanceof AsyncTaskCompletionService.PublicationRejected)) {
                // A failed commit response cannot establish rollback. Never enqueue a second execution here.
                log.warn("Async publication requires reconciliation: id={}", taskId);
                return;
            }
            log.error("Async execution failed: id={}, type={}", taskId, task.getTaskType(), e);
            handleFailure(task, e.getMessage(), AsyncTaskFailureClassifier.isRetryable(e));
        } finally {
            execution.exit();
            executions.remove(token, execution);
        }
    }

    // ==================== Scheduled Cleanup ====================

    /**
     * Clean up old completed/failed tasks (retention: 7 days).
     * Runs every 6 hours.
     */
    @Scheduled(fixedDelay = 21600000) // 6 hours
    public void cleanupOldTasks() {
        if (clustered()) return;
        // @Scheduled thread: explicit scope (tenant-exemption W3, missed in W3b).
        MetaContext.runWithoutTenantFilter(() -> {
            int deleted = asyncTaskMapper.cleanupUnprotected();
            if (deleted > 0) {
                log.info("Cleaned up {} old async tasks (older than 7 days)", deleted);
            }
        });
    }

    // ==================== Private Helpers ====================

    private int finishOwnedTask(AsyncTask task) {
        // Only the registry write bypasses ambient identity; SQL requires tenant/id/live execution token.
        return MetaContext.runWithoutTenantFilter(() -> asyncTaskMapper.finishOwned(task));
    }

    /**
     * Handle task failure with optional retry.
     */
    private void handleFailure(AsyncTask task, String errorMessage, boolean retryable) {
        if (!retryable) {
            log.warn("Async task failed with a deterministic error; retry suppressed: code={}, error={}",
                    task.getTaskCode(), errorMessage);
            failTask(task, errorMessage);
            return;
        }
        task.setRetryCount(task.getRetryCount() + 1);

        if (task.getRetryCount() < task.getMaxRetries()) {
            // Retry: reset to PENDING for re-execution
            log.warn("Async task failed, scheduling retry {}/{}: code={}, error={}",
                    task.getRetryCount(), task.getMaxRetries(), task.getTaskCode(), errorMessage);
            task.setStatus(AsyncTask.STATUS_PENDING);
            task.setProgressMessage("Retry " + task.getRetryCount() + "/" + task.getMaxRetries());
            if (finishOwnedTask(task) != 1) return;

            // Re-submit for execution via dispatcher
            triggerExecution(task.getId(), task.getTenantId());
        } else {
            failTask(task, errorMessage);
        }
    }

    private void failTask(AsyncTask task, String errorMessage) {
        task.setStatus(AsyncTask.STATUS_FAILED);
        task.setErrorMessage(errorMessage);
        task.setCompletedAt(Instant.now());
        if (finishOwnedTask(task) != 1) return;
        log.error("Async task failed permanently: code={}, error={}", task.getTaskCode(), errorMessage);
    }

    private AsyncTaskDTO toDTO(AsyncTask entity) {
        AsyncTaskDTO dto = new AsyncTaskDTO();
        dto.setTaskCode(entity.getTaskCode());
        dto.setTaskType(entity.getTaskType());
        dto.setTaskName(entity.getTaskName());
        dto.setStatus(entity.getStatus());
        dto.setPriority(entity.getPriority());
        dto.setProgress(entity.getProgress());
        dto.setProgressMessage(entity.getProgressMessage());
        dto.setInputParams(entity.getInputParams());
        dto.setResultData(entity.getResultData());
        dto.setErrorMessage(entity.getErrorMessage());
        dto.setRetryCount(entity.getRetryCount());
        dto.setMaxRetries(entity.getMaxRetries());
        dto.setCreatedAt(toLocalDateTime(entity.getCreatedAt()));
        dto.setStartedAt(toLocalDateTime(entity.getStartedAt()));
        dto.setCompletedAt(toLocalDateTime(entity.getCompletedAt()));
        dto.setCancelledAt(toLocalDateTime(entity.getCancelledAt()));
        dto.setTimeoutSeconds(entity.getTimeoutSeconds());
        return dto;
    }

    private LocalDateTime toLocalDateTime(Instant instant) {
        if (instant == null) return null;
        return LocalDateTime.ofInstant(instant, ZoneOffset.UTC);
    }
}

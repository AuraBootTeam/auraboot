package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.meta.service.AsyncTaskResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.IOException;
import java.sql.SQLException;
import java.time.Instant;
import java.util.Objects;

/**
 * Trusted host entry for a single claimed domain export. The host owns admission, registry
 * review and commit fencing. Only the OSS service may construct the publication callback.
 */
@Component
public final class ClaimedExportRunner {
    private final JdbcTemplate writer;
    private final AsyncTaskMapper tasks;
    private final ObjectMapper json;
    private final DomainExportTaskService exports;
    private final AsyncTaskCompletionService completion;

    public ClaimedExportRunner(JdbcTemplate writer, AsyncTaskMapper tasks, ObjectMapper json,
                               DomainExportTaskService exports, AsyncTaskCompletionService completion) {
        this.writer = Objects.requireNonNull(writer);
        this.tasks = Objects.requireNonNull(tasks);
        this.json = Objects.requireNonNull(json);
        this.exports = Objects.requireNonNull(exports);
        this.completion = Objects.requireNonNull(completion);
    }

    @FunctionalInterface
    public interface Generator {
        AsyncTaskResult generate(String registrySnapshot) throws IOException;
    }

    /** Internal wiring only. Call synchronously on the owning thread using a single attempt permit. */
    public interface Host {
        boolean generationStopped();
        AsyncTaskResult generate(Generator generator) throws IOException, SQLException;
        boolean publish(AsyncTask task, Runnable publication, AsyncTaskCompletionService completion) throws SQLException;
    }

    @SuppressWarnings("try")
    public boolean execute(AsyncTaskExecutionContext.Snapshot claim, String reviewedInput, Host host)
            throws IOException, SQLException {
        Objects.requireNonNull(host);
        if (AsyncTaskExecutionContext.isActive() || TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isSynchronizationActive()
                || TransactionSynchronizationManager.hasResource(Objects.requireNonNull(writer.getDataSource())))
            throw new IllegalStateException("Export requires a clean writer thread");
        verify(claim, reviewedInput, host);
        var input = json.readTree(reviewedInput);
        if (input == null || !input.isObject() || input.size() != 2
                || !input.path("resumeOnRestart").isBoolean() || !input.path("resumeOnRestart").booleanValue()
                || !input.path("exportTaskPid").isTextual() || input.path("exportTaskPid").textValue().isBlank())
            throw new AccessDeniedException("Invalid claimed export input");

        class Generation implements Generator {
            private final Thread owner = Thread.currentThread();
            private boolean open = true;
            private AsyncTaskResult result;
            private Runnable publication;
            @Override public AsyncTaskResult generate(String snapshot) throws IOException {
                if (Thread.currentThread() != owner || !open || AsyncTaskExecutionContext.require() != claim)
                    throw new IllegalStateException("Inactive export generation");
                open = false;
                verify(claim, reviewedInput, host);
                result = exports.executeReviewed(input, (percent, message) -> {
                    if (Thread.currentThread() != owner || AsyncTaskExecutionContext.require() != claim
                            || tasks.updateOwnedProgress(claim.taskId(), claim.tenantId(), claim.token(),
                                    Math.clamp(percent, 0, 99), message) != 1)
                        throw new IllegalStateException("Export progress lost ownership");
                }, Objects.requireNonNull(snapshot));
                publication = result.getTransactionalCompletion();
                return result;
            }
        }
        var generation = new Generation();
        AsyncTaskResult result;
        try (var scope = AsyncTaskExecutionContext.enter(claim, host::generationStopped, input, tasks)) {
            result = host.generate(generation);
            if (result == null || result != generation.result || !result.isSuccess() || generation.publication == null
                    || generation.publication != result.getTransactionalCompletion())
                throw new IllegalStateException("Missing or substituted export result");
        } finally {
            generation.open = false;
        }

        verify(claim, reviewedInput, host);
        var task = new AsyncTask();
        task.setId(claim.taskId());
        task.setTaskCode(claim.taskCode());
        task.setTaskType(DomainExportTaskService.TASK_TYPE);
        task.setTenantId(claim.tenantId());
        task.setCreatedBy(claim.createdBy());
        task.setExecutionToken(claim.token());
        task.setStatus(AsyncTask.STATUS_COMPLETED);
        task.setCompletedAt(Instant.now());
        task.setProgress(100);
        task.setRetryCount(0); // finishOwned retains the higher persisted counter.
        task.setResultData(result.getData());
        // The host transitions from generation to publishing before entering the completion proxy.
        // Its publication guard and the transactional task lock now fence the commit.
        try (var scope = AsyncTaskExecutionContext.enter(claim)) {
            return host.publish(task, generation.publication, completion);
        }
    }

    private void verify(AsyncTaskExecutionContext.Snapshot claim, String input, Host host) {
        if (claim == null || !MetaContext.exists() || claim.tenantId() == null || claim.createdBy() == null
                || !claim.tenantId().equals(MetaContext.getCurrentTenantId())
                || !claim.createdBy().equals(MetaContext.getCurrentUserId())
                || claim.token() == null || claim.token().isBlank() || input == null
                || host.generationStopped() || !Boolean.TRUE.equals(writer.queryForObject("""
                    SELECT EXISTS (SELECT 1 FROM ab_async_task
                     WHERE tenant_id=? AND id=? AND task_code=? AND created_by=? AND task_type='domain-export'
                       AND status='running' AND execution_token=? AND lease_until>clock_timestamp()
                       AND input_params::text=?)
                    """, Boolean.class, claim.tenantId(), claim.taskId(), claim.taskCode(), claim.createdBy(),
                    claim.token(), input)) || host.generationStopped())
            throw new AccessDeniedException("Inactive or changed export claim");
    }
}

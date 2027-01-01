package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.meta.service.AsyncTaskResult;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Objects;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * Trusted host entry for an already claimed, direct command. No discovery, retries or finalization.
 * The host may veto delivery or require a particular handler instance. It cannot supply an IAM grant.
 */
@Component
@RequiredArgsConstructor
public final class ClaimedCommandRunner {
    private final JdbcTemplate writer;
    private final AsyncTaskMapper tasks;
    private final ObjectMapper json;
    private final CommandHandlerAsyncTaskExecutor executor;

    // Internal marker, never reconstructed from exception classes, messages or serialized task data.
    private static final class MembershipRejected extends AsyncTaskResult {
        private MembershipRejected() {
            setErrorMessage("Command task initiator is not an active tenant member");
        }
    }

    private static final class VersionRejected extends AsyncTaskResult {
        private VersionRejected() { setErrorMessage("Deferred target version changed"); }
    }

    static AsyncTaskResult versionRejected() { return new VersionRejected(); }

    public static boolean isVersionRejection(AsyncTaskResult result) {
        return result instanceof VersionRejected && !result.isSuccess() && !result.isRetryable()
                && result.getData()==null && result.getTransactionalCompletion()==null;
    }

    // Only a pre-dispatch version conflict may carry this one-use audit into finishOwned.
    private static final class PendingVersionRejection extends AsyncTaskResult {
        private final AsyncTaskExecutionContext.Snapshot owner;
        private final javax.sql.DataSource writer;
        private final java.util.concurrent.atomic.AtomicReference<Runnable> audit;

        private PendingVersionRejection(AsyncTaskExecutionContext.Snapshot owner, javax.sql.DataSource writer,
                                        Runnable audit) {
            this.owner = Objects.requireNonNull(owner);
            this.writer = Objects.requireNonNull(writer);
            this.audit = new java.util.concurrent.atomic.AtomicReference<>(Objects.requireNonNull(audit));
            setErrorMessage("Deferred target version changed");
        }
    }

    static AsyncTaskResult pendingVersionRejection(AsyncTaskExecutionContext.Snapshot owner,
                                                   javax.sql.DataSource writer, Runnable audit) {
        return new PendingVersionRejection(owner, writer, audit);
    }

    public static boolean isPendingVersionRejection(AsyncTaskResult result) {
        return result instanceof PendingVersionRejection pending && pending.audit.get() != null
                && !result.isSuccess() && !result.isRetryable() && result.getData() == null
                && result.getTransactionalCompletion() == null
                && "Deferred target version changed".equals(result.getErrorMessage());
    }

    public static void writeVersionRejectionAudit(AsyncTaskResult result, AsyncTaskExecutionContext.Snapshot claim) {
        if (!(result instanceof PendingVersionRejection pending) || !isPendingVersionRejection(result)
                || !pending.owner.equals(claim) || !TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly()
                || !TransactionSynchronizationManager.hasResource(pending.writer))
            throw new IllegalStateException("Version rejection requires the owning writer transaction");
        Runnable audit = pending.audit.getAndSet(null);
        if (audit == null) throw new IllegalStateException("Version rejection already consumed");
        audit.run();
    }

    static AsyncTaskResult membershipRejected() { return new MembershipRejected(); }

    public static boolean isMembershipRejection(AsyncTaskResult result) {
        return result instanceof MembershipRejected && !result.isSuccess() && !result.isRetryable()
                && result.getData()==null && result.getTransactionalCompletion()==null;
    }

    /**
     * Host-only sink. All effects must join the supplied checkpoint transaction.
     * A serialization rejection inside append may be replayed in a fresh authorized checkpoint.
     * External calls and independently committed writes are forbidden.
     */
    @FunctionalInterface
    public interface Terminal {
        void append(String command, String model, java.util.Map<String,Object> payload,
                    java.util.Map<String,Object> result);
    }

    public AsyncTaskResult execute(AsyncTaskExecutionContext.Snapshot claim, String reviewedInput,
                                   DataSourceTransactionManager checkpoints, BooleanSupplier stopped,
                                   Supplier<CommandHandlerExtension> approvedInstance) {
        return run(claim, reviewedInput, checkpoints, stopped, approvedInstance, null);
    }

    public AsyncTaskResult executeWithTerminal(AsyncTaskExecutionContext.Snapshot claim, String reviewedInput,
                                   DataSourceTransactionManager checkpoints, BooleanSupplier stopped,
                                   Supplier<CommandHandlerExtension> approvedInstance, Terminal terminal) {
        return run(claim, reviewedInput, checkpoints, stopped, approvedInstance, Objects.requireNonNull(terminal));
    }

    @SuppressWarnings("try")
    private AsyncTaskResult run(AsyncTaskExecutionContext.Snapshot claim, String reviewedInput,
                                DataSourceTransactionManager checkpoints, BooleanSupplier stopped,
                                Supplier<CommandHandlerExtension> approvedInstance, Terminal terminal) {
        Objects.requireNonNull(approvedInstance);
        if (AsyncTaskExecutionContext.isActive() || TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isSynchronizationActive()
                || checkpoints.getDataSource() != writer.getDataSource()
                || TransactionSynchronizationManager.hasResource(writer.getDataSource()))
            throw new IllegalStateException("Direct delivery requires a clean thread and the same writer");

        verify(claim,reviewedInput,stopped);
        try {
            var input=json.readTree(reviewedInput);
            if (input==null || !input.isObject() || !input.path("tenantId").isIntegralNumber()
                    || !input.path("tenantId").canConvertToLong() || input.path("tenantId").longValue()!=claim.tenantId()
                    || !input.path("userId").isIntegralNumber() || !input.path("userId").canConvertToLong()
                    || input.path("userId").longValue()!=claim.createdBy()
                    || (input.has("dispatchThroughPipeline") && (!input.get("dispatchThroughPipeline").isBoolean()
                    || input.get("dispatchThroughPipeline").booleanValue())))
                throw new AccessDeniedException("Invalid claimed direct command");
            try (var scope=AsyncTaskExecutionContext.enter(claim,stopped,input,tasks)) {
                return executor.executeReviewed(input, (percentage,message)->{}, checkpoints, ()->{
                    verify(claim,reviewedInput,stopped);
                    return approvedInstance.get();
                }, terminal);
            }
        } catch (JsonProcessingException malformed) {
            throw new AccessDeniedException("Invalid reviewed command input");
        }
    }

    private void verify(AsyncTaskExecutionContext.Snapshot claim,String input,BooleanSupplier stopped) {
        if (stopped.getAsBoolean() || input==null || claim.token()==null || claim.token().isBlank()
                || !Boolean.TRUE.equals(writer.query("""
                        SELECT input_params::text FROM ab_async_task
                        WHERE tenant_id=? AND id=? AND task_code=? AND task_type='command-handler'
                          AND created_by=? AND status='running' AND execution_token=?
                          AND lease_until>clock_timestamp()
                        """, rows -> rows.next() && input.equals(rows.getString(1)) && !rows.next(),
                        claim.tenantId(),claim.taskId(),claim.taskCode(),claim.createdBy(),claim.token())))
            throw new AccessDeniedException("Inactive or changed command claim");
    }
}

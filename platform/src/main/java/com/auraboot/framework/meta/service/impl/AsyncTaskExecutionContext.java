package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Objects;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/** Host-only authority. Scope identity is intentionally not propagated to child threads. */
public final class AsyncTaskExecutionContext {
    private AsyncTaskExecutionContext() {}
    public record Snapshot(Long taskId,String taskCode,Long tenantId,Long createdBy,String token) {}
    private static final ThreadLocal<Frame> CURRENT = new ThreadLocal<>();
    private static final class Frame {
        final Snapshot claim;
        final BooleanSupplier stopped;
        final JsonNode input;
        final AsyncTaskMapper tasks;
        Runnable reauthorize;
        AsyncPipelineReview review;
        org.springframework.transaction.support.TransactionSynchronization checkpoint;

        Frame(Snapshot claim, BooleanSupplier stopped, JsonNode input, AsyncTaskMapper tasks) {
            this.claim = claim;
            this.stopped = stopped;
            this.input = input == null ? null : input.deepCopy();
            this.tasks = tasks;
        }
    }

    public static boolean isActive() { return CURRENT.get() != null; }

    public static Snapshot require() {
        var frame = CURRENT.get();
        if (frame == null || frame.stopped.getAsBoolean())
            throw new IllegalStateException("No live asynchronous execution context");
        return frame.claim;
    }

    static boolean matches(Long tenant, Long user, JsonNode input) {
        if (!isActive() || tenant == null || user == null) return false;
        var claim = require();
        var frame = CURRENT.get();
        return tenant.equals(claim.tenantId()) && user.equals(claim.createdBy())
                && (frame.tasks == null || Objects.equals(frame.input,input));
    }

    static void approvePipeline(AsyncPipelineReview review) {
        require();
        var frame=CURRENT.get();
        if (frame.review!=null || frame.tasks==null || frame.input==null
                || !frame.input.path("dispatchThroughPipeline").isBoolean()
                || !frame.input.path("dispatchThroughPipeline").booleanValue())
            throw new IllegalStateException("Not a reviewed pipeline attempt");
        frame.review=Objects.requireNonNull(review);
    }

    public static AsyncPipelineReview pipelineReview() {
        var frame=CURRENT.get();
        return frame==null ? null : frame.review;
    }

    static void authorizeCheckpoints(Runnable reauthorize) {
        require();
        CURRENT.get().reauthorize = Objects.requireNonNull(reauthorize);
    }

    /** Captured at bridge construction, including when built in the pipeline. */
    public static final class Checkpoint {
        private final Frame expected = CURRENT.get();

        public void check() {
            if (expected != CURRENT.get()) throw new IllegalStateException("Checkpoint scope changed");
            if (expected == null) return;
            var claim = require();
            if (expected.tasks == null || expected.reauthorize == null
                    || !claim.tenantId().equals(MetaContext.getCurrentTenantId())
                    || !Objects.equals(claim.createdBy(),MetaContext.getCurrentUserId()))
                throw new IllegalStateException("Missing checkpoint authority");
        }

        public void beforeBegin() {
            check();
            if (expected != null && expected.checkpoint != null)
                throw new IllegalStateException("Nested checkpoints would wait on their own task lock");
        }

        public Snapshot requireParent() {
            check();
            if (expected == null || expected.review != null || expected.checkpoint == null
                    || !TransactionSynchronizationManager.isActualTransactionActive()
                    || !TransactionSynchronizationManager.isSynchronizationActive()
                    || !TransactionSynchronizationManager.getSynchronizations().contains(expected.checkpoint))
                throw new IllegalStateException("Child submission requires the original checkpoint transaction");
            return require();
        }

        public <T> T apply(Supplier<T> work) {
            beforeBegin();
            if (expected == null) return work.get();
            if (!TransactionSynchronizationManager.isActualTransactionActive())
                throw new IllegalStateException("Independent transaction required");
            var claim = require();
            if (MetaContext.runWithoutTenantFilter(() -> expected.review==null
                    ? expected.tasks.lockOwnedExecution(claim.taskId(),claim.tenantId(),claim.token())
                    : expected.tasks.lockPipelineExecution(claim.taskId(),claim.tenantId(),claim.createdBy(),
                            claim.taskCode(),claim.token(),expected.input)) == null)
                throw new IllegalStateException("Checkpoint lease lost");
            expected.checkpoint = new org.springframework.transaction.support.TransactionSynchronization() {};
            TransactionSynchronizationManager.registerSynchronization(expected.checkpoint);
            try {
                return DynamicDataQueryScope.inFreshSnapshot(() -> {
                    expected.reauthorize.run();
                    check();
                    T result = work.get();
                    check();
                    if (MetaContext.runWithoutTenantFilter(() -> expected.tasks.checkpointOwned(
                            claim.taskId(),claim.tenantId(),claim.token())) != 1)
                        throw new IllegalStateException("Checkpoint lease expired");
                    return result;
                });
            } finally {
                expected.checkpoint = null;
            }
        }
    }

    interface Scope extends AutoCloseable { @Override void close(); }
    static Scope enter(Snapshot snapshot) { return enter(snapshot, () -> false, null, null); }
    static Scope enter(Snapshot snapshot, BooleanSupplier stopped, JsonNode input, AsyncTaskMapper tasks) {
        if (snapshot==null || snapshot.taskId()==null || snapshot.tenantId()==null
                || snapshot.taskCode()==null || snapshot.token()==null || snapshot.token().isBlank())
            throw new IllegalArgumentException("A claimed task identity and token are required");
        Frame previous = CURRENT.get();
        CURRENT.set(new Frame(snapshot, stopped, input, tasks));
        return () -> { if (previous==null) CURRENT.remove(); else CURRENT.set(previous); };
    }
}

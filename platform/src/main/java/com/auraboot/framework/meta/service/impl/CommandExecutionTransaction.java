package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.service.impl.pipeline.PreActionConstants;
import com.auraboot.framework.plugin.extension.BusinessResourceAuthorization;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.CannotSerializeTransactionException;
import org.springframework.jdbc.UncategorizedSQLException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/** Establish the physical command transaction before loading metadata or running any pipeline phase. */
@Component
@RequiredArgsConstructor
@lombok.extern.slf4j.Slf4j
public class CommandExecutionTransaction {
    private java.util.Set<String> snapshotEventSources = java.util.Set.of();

    /** Synchronous listeners that use native model projections must share a coherent source transaction. */
    @org.springframework.beans.factory.annotation.Value("${aura.commands.snapshot-event-sources:}")
    void configureSnapshotEventSources(String sources) {
        var codes = new java.util.HashSet<String>();
        if (!sources.isBlank()) {
            for (String item : sources.split(",", -1)) {
                String code = item.trim();
                if (code.isEmpty() || code.contains("*") || !codes.add(code)) {
                    throw new IllegalArgumentException("Invalid or repeated snapshot event source");
                }
            }
        }
        snapshotEventSources = java.util.Set.copyOf(codes);
    }

    /** Effective server-side policy, also used by synchronous listener startup checks. */
    public boolean isSnapshotEventSource(String commandCode) {
        return commandCode != null && snapshotEventSources.contains(commandCode);
    }

    private static final ThreadLocal<Boolean> IN_COMMAND_TRANSACTION = new ThreadLocal<>();
    private record HeldConcurrency(String commandCode, String key) {}
    private static final ThreadLocal<HeldConcurrency> HELD_CONCURRENCY = new ThreadLocal<>();

    /** True while a command's own (contractually REPEATABLE_READ) transaction is active on this thread. */
    public static boolean insideCommandTransaction() {
        return Boolean.TRUE.equals(IN_COMMAND_TRANSACTION.get());
    }

    private final PlatformTransactionManager transactions;
    private final ExtensionRegistry extensions;

    // Cold tables can put unrelated tenants on a single predicate-locked index page.
    // This local scheduling hint never replaces isolation, authorization or a business lock.
    private Map<String, Semaphore> admission = Map.of();
    private int admissionWaitMillis = 250;

    // Bound servlet-thread occupancy even if a deployment misconfigures the queue.
    @org.springframework.beans.factory.annotation.Value("${aura.commands.serializable-admission-wait-ms:250}")
    void configureAdmissionWait(int millis) {
        if (millis < 1 || millis > 2000) {
            throw new IllegalArgumentException("Serializable admission wait must be 1 to 2000 ms");
        }
        admissionWaitMillis = millis;
    }

    @org.springframework.beans.factory.annotation.Value("${aura.commands.serializable-admission:}")
    void configureAdmission(String commands) {
        Map<String, Semaphore> configured = new HashMap<>();
        // Commas separate independent groups. A plus joins commands that modify
        // the same tables, for example receipt and rejection of one shipment.
        if (!commands.isBlank()) {
            for (String group : commands.split(",", -1)) {
                var slot = new Semaphore(1, true);
                for (String name : group.split("[+]", -1)) {
                    if (name.isBlank() || configured.putIfAbsent(name.trim(), slot) != null) {
                        throw new IllegalArgumentException("Empty or repeated command in serializable admission");
                    }
                }
            }
        }
        admission = Map.copyOf(configured);
    }

    private Semaphore enterAdmission(String commandCode) {
        var permit = admission.get(commandCode);
        if (permit == null) return null;
        try {
            if (permit.tryAcquire(0, TimeUnit.MILLISECONDS)) return permit;
            long start = System.nanoTime();
            boolean acquired = permit.tryAcquire(admissionWaitMillis, TimeUnit.MILLISECONDS);
            log.debug("Serializable admission {} acquired={} waitMicros={}", commandCode, acquired,
                    TimeUnit.NANOSECONDS.toMicros(System.nanoTime() - start));
            // On saturation use ordinary concurrent execution and its existing retry policy.
            return acquired ? permit : null;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new CannotAcquireLockException("Interrupted before command transaction", interrupted);
        }
    }

    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.meta.service.ConcurrencyGuard concurrency;

    /** The executor must not reacquire a lock already held around its complete transaction. */
    public boolean holdsConcurrencyGuard(String commandCode, String key) {
        var held = HELD_CONCURRENCY.get();
        if (held == null || !held.commandCode().equals(commandCode)) return false;
        if (!Objects.equals(held.key(), key))
            throw new AccessDeniedException("Command concurrency configuration changed before execution");
        return true;
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.DomainCommandAuthorization domains;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.meta.mapper.CommandDefinitionMapper definitions;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.impl.PermissionSnapshotCache snapshots;

    private com.auraboot.framework.meta.entity.CommandDefinition currentCommand(String commandCode) {
        return definitions == null ? null : definitions.findCurrentByCode(commandCode);
    }

    private static java.util.Map<String,Object> configuration(
            com.auraboot.framework.meta.entity.CommandDefinition command) {
        if (command == null || command.getExecutionConfig() == null) return java.util.Map.of();
        return com.auraboot.framework.common.util.JsonUtil.parse(command.getExecutionConfig(), new com.fasterxml.jackson.core.type.TypeReference<java.util.Map<String,Object>>() {});
    }
    private boolean domainCommand(java.util.Map<String,Object> config) {
        if (snapshots == null || !(config.get("permissions") instanceof java.util.List<?> codes)) return false;
        return codes.stream().anyMatch(code -> code instanceof String value && !com.auraboot.framework.permission.service.DomainPermissionPolicy.models(
                snapshots.resolvePermissionDefinition(com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId(), value)).isEmpty());
    }

    // The rule phase performs an ordinary projected list read inside the owning transaction.
    private static boolean readsRuleContext(java.util.Map<String, Object> config) {
        if (!(config.get("preActions") instanceof java.util.List<?> actions)) return false;
        for (Object entry : actions) {
            if (entry instanceof java.util.Map<?, ?> action
                    && PreActionConstants.TYPE_RUN_RULE.equals(action.get("type"))
                    && action.get("contextLookup") instanceof java.util.List<?> lookups
                    && !lookups.isEmpty()) return true;
        }
        return false;
    }

    private static final java.util.Set<String> CREATING_SIDE_EFFECTS =
            java.util.Set.of("create_record", "batch_create_record", "batch_create_records", "document_flow");
    private static final java.util.Set<String> CREATING_POST_ACTIONS = java.util.Set.of("create_record", "create_children");

    /** True when the command declares an effect that inserts records through the ordinary record write. */
    static boolean declaresRecordCreation(java.util.Map<String,Object> config) {
        if (config == null) return false;
        return declares(config.get("sideEffects"), "action", CREATING_SIDE_EFFECTS)
                || declares(config.get("postActions"), "type", CREATING_POST_ACTIONS);
    }

    // Each executor reads the named key first and falls back to the other one. A side effect is
    // either one action or holds nested `actions`, which name their kind by `type`.
    private static boolean declares(Object effects, String first, java.util.Set<String> creating) {
        if (!(effects instanceof java.util.List<?> list)) return false;
        for (Object effect : list) {
            if (!(effect instanceof java.util.Map<?,?> entry)) continue;
            if (creating.contains(kind(entry, first))) return true;
            if ("action".equals(first) && entry.get("actions") instanceof java.util.List<?> actions)
                for (Object action : actions)
                    if (action instanceof java.util.Map<?,?> item && creating.contains(kind(item, "type"))) return true;
        }
        return false;
    }

    private static String kind(java.util.Map<?,?> effect, String first) {
        Object value = effect.get(first);
        if (!(value instanceof String text)) value = effect.get("action".equals(first) ? "type" : "action");
        return value instanceof String text ? text : "";
    }

    /** The automatic minimum: repeatable read, raised to serializable by declaration or by the caller's transaction. */
    private static BusinessResourceAuthorization.ReadIsolation coherentMinimum(java.util.Map<String,Object> config) {
        boolean serializable = com.auraboot.framework.meta.transaction.CommandTransactionIsolationPolicy.requiresSerializable(config)
                || Integer.valueOf(org.springframework.transaction.TransactionDefinition.ISOLATION_SERIALIZABLE).equals(
                        TransactionSynchronizationManager.getCurrentTransactionIsolationLevel());
        return serializable ? BusinessResourceAuthorization.ReadIsolation.SERIALIZABLE
                : BusinessResourceAuthorization.ReadIsolation.REPEATABLE_READ;
    }

    private static final class HandlerRollback extends CannotSerializeTransactionException {
        HandlerRollback(Throwable cause) {
            super("Transactional handler serialization failure", cause);
        }
    }

    public <T> T execute(String commandCode, boolean dryRun, Supplier<T> operation) {
        return execute(commandCode, dryRun, false, operation);
    }

    <T> T execute(String commandCode, boolean dryRun, boolean identifiedUpdate, Supplier<T> operation) {
        boolean ownsTransaction = !TransactionSynchronizationManager.isActualTransactionActive();
        try {
            return invoke(commandCode, dryRun, identifiedUpdate && ownsTransaction && !dryRun, operation);
        } catch (HandlerRollback conflict) {
            // The transaction has rolled back. Re-enter the entire pipeline once,
            // keeping the original expected version, authorization and request identity.
            log.info("Retrying {} after handler serialization rollback", commandCode);
            return invoke(commandCode, false, false, operation);
        } catch (com.auraboot.framework.meta.exception.CurrentStateTargetLockConflictException conflict) {
            // CATCH: only the pre-handler current-state row lock emits this signal. The owned
            // physical transaction has rolled back, including its idempotency claim. Re-enter
            // once with fresh metadata and authorization; never replay a caller's atomic unit.
            if (!ownsTransaction) {
                // Consume the restart signal at its own invocation. A nested command must
                // not cause an already-started outer handler to be replayed, even at the
                // same command code. Preserve the ordinary serialization-conflict outcome.
                throw new CannotSerializeTransactionException(
                        "Current-state target lock conflicted inside the caller transaction", conflict);
            }
            if (dryRun) throw conflict;
            log.info("Re-executing current-state command {} after target-lock serialization rollback", commandCode);
            return invoke(commandCode, false, false, operation);
        }
    }

    private <T> T invoke(String commandCode, boolean dryRun, boolean retry, Supplier<T> operation) {
        return domains == null ? executeTransaction(commandCode, dryRun, retry, operation)
                : domains.withinInvocation(() -> executeTransaction(commandCode, dryRun, retry, operation));
    }

    private <T> T executeTransaction(String commandCode, boolean dryRun, boolean retry, Supplier<T> operation) {
        var command = currentCommand(commandCode);
        var config = configuration(command);
        Object configured = config.get("concurrencyKey");
        boolean held = holdsConcurrencyGuard(commandCode, configured instanceof String key ? key : null);
        // A constant server-authored key needs no payload/record evaluation. Acquire it before
        // opening the physical transaction, and retain it through commit: taking it after an RR
        // snapshot exists cannot make an immutable child's newly committed head visible.
        if (!held && !TransactionSynchronizationManager.isActualTransactionActive()
                && configured instanceof String key && !key.isBlank() && !key.contains("${")) {
            if (concurrency == null) throw new IllegalStateException("The command concurrency guard is unavailable");
            long timeout = config.get("lockTimeoutMs") instanceof Number number ? number.longValue() : 5000L;
            return concurrency.executeWithLock(key, timeout, () -> {
                var previous = HELD_CONCURRENCY.get();
                HELD_CONCURRENCY.set(new HeldConcurrency(commandCode, key));
                try { return executeTransaction(commandCode, dryRun, retry, operation); }
                finally { if (previous == null) HELD_CONCURRENCY.remove(); else HELD_CONCURRENCY.set(previous); }
            });
        }
        // Handlers are resolved by the same key the pipeline phases use. A command may
        // delegate to a handler registered under another code; looking it up by the
        // command's own code found nothing, so the transaction opened without that
        // handler's isolation and the handler phase rejected the command.
        var handlerCode = CommandExecutorUtils.resolvePluginHandlerCode(commandCode, config);
        // Code-owned resource protection stays bound to the command code even when metadata changes its handler.
        var owner = extensions.getBusinessResourceOwner(commandCode).orElse(null);
        var resourceIsolation = owner instanceof BusinessResourceAuthorization resource ? resource.resourceReadIsolation() : null;
        var handler = extensions.getCommandHandler(handlerCode).orElse(null);
        var handlerIsolation = handler == null ? null : handler.commandReadIsolation();
        if (resourceIsolation != null && handlerIsolation != null && resourceIsolation != handlerIsolation)
            throw new AccessDeniedException("Conflicting command owner transaction requirements");
        var isolation = resourceIsolation != null ? resourceIsolation : handlerIsolation;
        var template = new TransactionTemplate(transactions);
        if (AsyncTaskExecutionContext.pipelineReview()!=null) template.setTimeout(8);
        boolean domain = domainCommand(config);
        if (isolation == null && domain) isolation = coherentMinimum(config);
        // Chained secondaries run in this same transaction and are verified against it before
        // they execute, so their requirement must take part in opening it: a secondary that
        // reads outside the permit scope can neither declare (the guard rejects a transaction
        // it did not shape) nor stay silent (the coherent-read gate rejects a non-snapshot
        // transaction). Checked after the domain default so a secondary cannot relax it.
        var secondaries = extensions.getSecondaryCommandHandlers(handlerCode);
        // A retry repeats the complete transaction, including every chained writer.
        // The default for an extension without an explicit declaration is false.
        boolean canRetry = retry && handler != null && commandCode.equals(handlerCode)
                && handler.supportsSerializationRetry(commandCode)
                && secondaries.stream().allMatch(secondary -> secondary.supportsSerializationRetry(commandCode));
        for (var secondary : secondaries) {
            var required = secondary.commandReadIsolation();
            if (required == null) continue;
            if (isolation != null && isolation != required)
                throw new AccessDeniedException("Conflicting command owner transaction requirements");
            isolation = required;
        }
        if (readsRuleContext(config)) {
            if (isolation == null) isolation = coherentMinimum(config);
            if (isolation == BusinessResourceAuthorization.ReadIsolation.READ_COMMITTED)
                throw new AccessDeniedException("Rule lookup requires a coherent command snapshot");
        }
        // A declared record-creating effect is an ordinary write outside the command's permit
        // scope: the native field authorization decides it on the locked row and admits it only
        // from a coherent transaction. Checked after the secondaries, so a declared requirement
        // is neither contradicted nor relaxed. Update and aggregate effects write through the
        // scoped SQL path and keep their own guards. Cascades read child rows through the
        // ordinary projection before deleting them, so they need the same coherent view.
        boolean effectDerived = isolation == null && (declaresRecordCreation(config)
                || config.get("cascadeDelete") instanceof java.util.List<?> cascades && !cascades.isEmpty());
        if (effectDerived) isolation = coherentMinimum(config);
        // The executor's own read for a query takes the native read projection, which answers a
        // record only from a coherent transaction. A query without a plugin handler has nothing
        // that states that requirement, so the minimum is derived from the command itself. It is
        // the same derived minimum as a declared effect: not an owner contract.
        boolean readDerived = isolation == null && handler == null
                && extensions.getSecondaryCommandHandlers(handlerCode).isEmpty()
                && command != null && command.getModelCode() != null && !command.getModelCode().isBlank()
                && ExecutorReadQuery.isQuery(config);
        if (readDerived) {
            isolation = coherentMinimum(config);
        }
        boolean eventSource = !dryRun && isSnapshotEventSource(commandCode);
        if (eventSource) {
            if (isolation == BusinessResourceAuthorization.ReadIsolation.READ_COMMITTED) {
                throw new AccessDeniedException("Synchronous event source conflicts with command isolation");
            }
            if (isolation == null) isolation = coherentMinimum(config);
        }
        if (isolation != null) {
            // Preserve the caller's atomic unit: never suspend it just to satisfy an owner.
            // An existing transaction must already attest the exact required isolation.
            if (TransactionSynchronizationManager.isActualTransactionActive()
                    && !Objects.equals(TransactionSynchronizationManager.getCurrentTransactionIsolationLevel(), isolation.jdbcLevel())) {
                // Owner and synchronous listener contracts close a weaker caller transaction. The minimum derived
                // from a declared effect or from the executor's own read does not: a delivery that
                // runs the command inside its own transaction keeps that transaction (machine
                // deliveries never reach the native field authorization), and a write that is
                // gated there is refused with the level it needs.
                if (eventSource || (!effectDerived && !readDerived)) {
                    throw new AccessDeniedException("The existing command transaction does not satisfy the resource isolation contract");
                }
                isolation = null;
            } else template.setIsolationLevel(isolation.jdbcLevel());
        }
        Integer previousIsolation = TransactionSynchronizationManager.getCurrentTransactionIsolationLevel();
        if (isolation != null) {
            // Maintain the isolation ThreadLocal for the transaction this template begins:
            // coherent-read gates (native field projection, serializable resolvers) read it,
            // and template-begun transactions do not populate it by themselves.
            TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(isolation.jdbcLevel());
        }
        Boolean previousCommand = IN_COMMAND_TRANSACTION.get();
        IN_COMMAND_TRANSACTION.set(Boolean.TRUE);
        Semaphore permit = null;
        try {
            if (canRetry && isolation == BusinessResourceAuthorization.ReadIsolation.SERIALIZABLE) {
                permit = enterAdmission(commandCode);
            }
            return template.execute(status -> {
                if (dryRun) status.setRollbackOnly();
                // Boundary phases may suspend this transaction for their own isolated authorization.
                // Handler-local projection caches must start after those boundaries, not around them.
                return operation.get();
            });
        } catch (CannotAcquireLockException | CannotSerializeTransactionException | UncategorizedSQLException failure) {
            // A best-effort audit write may encounter 40001 first. PostgreSQL then
            // reports 25P02 on the next statement and retains the original cause.
            // An aborted transaction alone is insufficient evidence for a retry.
            if (failure instanceof UncategorizedSQLException aborted
                    && !"25P02".equals(aborted.getSQLException().getSQLState())) throw failure;
            // Spring JDBC can classify SQLSTATE 40001 from Connection.commit as lock acquisition.
            if (failure.getRootCause() instanceof SQLException sql && "40001".equals(sql.getSQLState())) {
                if (failure instanceof com.auraboot.framework.meta.exception.CurrentStateTargetLockConflictException lock) {
                    throw lock;
                }
                if (canRetry) throw new HandlerRollback(failure);
                if (failure instanceof CannotSerializeTransactionException conflict) throw conflict;
                throw new CannotSerializeTransactionException("Command transaction conflicted", failure);
            }
            throw failure;
        } finally {
            if (permit != null) permit.release();
            if (previousCommand == null) IN_COMMAND_TRANSACTION.remove();
            else IN_COMMAND_TRANSACTION.set(previousCommand);
            TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(previousIsolation);
        }
    }
}

package com.auraboot.framework.scheduler.plan;

import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Supplier;

import static com.auraboot.framework.scheduler.plan.ScheduleTimeline.*;

/**
 * Opt-in business database operations for reviewed, parameterless interval scans.
 * No timer, remote call, handler dispatch or Spring auto-registration. A receipt is a scan
 * obligation, never an acknowledgement of individual outbox events.
 */
public final class SystemScanScheduleStore {
    public enum Scan {
        POLL("sys-outbox-poll", "pollAndDispatch"),
        RECONCILE("sys-outbox-reconcile", "reconcile");

        final String pid;
        final String method;
        Scan(String pid, String method) { this.pid = pid; this.method = method; }
        String contract() { return "outboxWorkerImpl." + method + "/1"; }
    }

    public record Target(Scan scan, long revision) {}
    public record Manual(UUID requestId, String actor, String digest) {
        public Manual {
            Objects.requireNonNull(requestId);
            if (actor.isBlank() || actor.length() > 256 || !digest.matches("[a-f0-9]{64}"))
                throw new IllegalArgumentException("Invalid manual identity");
        }
    }
    public enum Operation { INSTALL, DISABLE, ENABLE, TICK, MANUAL }

    /** Host verifies local admission and locks the current generation/authority until commit.
     * Must also verify cutover drain for INSTALL and actor permissions for MANUAL. Throw to veto. */
    @FunctionalInterface
    public interface Fence {
        void verify(Connection writer, UUID domain, Operation operation, Target expected, Manual manual);
    }

    private final UUID domain;
    private final DataSource writer;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Fence fence;

    public SystemScanScheduleStore(DataSource writer, UUID domain, Fence fence) {
        this.writer = Objects.requireNonNull(writer);
        this.domain = Objects.requireNonNull(domain);
        this.fence = Objects.requireNonNull(fence);
        db = new JdbcTemplate(writer);
        tx = new TransactionTemplate(new DataSourceTransactionManager(writer));
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        tx.setTimeout(10);
    }

    private <T> T guarded(Operation operation, Target expected, Manual manual, Supplier<T> action) {
        if (TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("Independent schedule transaction required");
        return tx.execute(status -> {
            db.execute("SET LOCAL lock_timeout = '2s'");
            T result = action.get();
            Connection connection = DataSourceUtils.getConnection(writer);
            try {
                fence.verify(connection, domain, operation, expected, manual);
            } finally {
                DataSourceUtils.releaseConnection(connection, writer);
            }
            return result;
        });
    }

    private long lock(Target target, String engine, boolean enabled) {
        return lock(target, engine, enabled, false);
    }

    private static final class DefinitionBusy extends RuntimeException {
        DefinitionBusy(DataAccessException cause) { super(cause); }
    }

    private long lock(Target target, String engine, boolean enabled, boolean immediate) {
        String query = """
                SELECT interval_ms FROM ab_scheduled_task
                WHERE pid=? AND definition_revision=? AND scheduler_type=? AND enabled=?
                  AND tenant_id IS NULL AND task_type='interval' AND interval_ms>0 AND timeout_ms>0
                  AND handler_bean='outboxWorkerImpl' AND handler_method=? AND params IS NULL
                  AND max_retries=0 AND NOT sharding_enabled AND external_job_id IS NULL
                  AND external_executor_app IS NULL AND route_strategy IS NULL
                  AND block_strategy IS NULL AND misfire_strategy IS NULL
                FOR UPDATE
                """;
        List<Long> periods;
        try {
            periods = db.queryForList(immediate ? query + " NOWAIT" : query,
                    Long.class, target.scan.pid, target.revision, engine, enabled, target.scan.method);
        } catch (DataAccessException failure) {
            // Only contention on this first read can yield the tick. Never hide a later
            // cursor, queue, authority, commit or rollback failure.
            if (immediate && failure.getMostSpecificCause() instanceof SQLException sql
                    && "55P03".equals(sql.getSQLState())) throw new DefinitionBusy(failure);
            throw failure;
        }
        if (periods.size() != 1) throw new IllegalStateException("Stale or ineligible scan definition");
        return periods.getFirst();
    }

    private long change(Target expected, boolean enabled) {
        return db.queryForObject("""
                UPDATE ab_scheduled_task SET scheduler_type='cluster',enabled=?,updated_at=clock_timestamp()
                WHERE pid=? AND definition_revision=? RETURNING definition_revision
                """, Long.class, enabled, expected.scan.pid, expected.revision);
    }

    /** Explicit first cutover. anchor is the reviewed first unconsumed tick, at database precision. */
    public Target install(Target disabled, Instant anchor, Misfire misfire, Limits limits) {
        if (anchor.getNano()%1000 != 0 || limits.grace().getNano()%1000000 != 0
                || limits.window().getNano()%1000000 != 0)
            throw new IllegalArgumentException("Unrepresentable schedule precision");
        return guarded(Operation.INSTALL, disabled, null, () -> {
            long period = lock(disabled, "local", false);
            new Interval(anchor, period).project(anchor, now(), misfire, limits);
            long revision = change(disabled, true);
            db.update("""
                    INSERT INTO ab_schedule_group(domain_id,scope_key,resource_key,concurrency_policy)
                    VALUES (?,'SYSTEM','outbox','SERIAL_QUEUE') ON CONFLICT DO NOTHING
                    """, domain);
            db.update("""
                    INSERT INTO ab_schedule_cursor(task_pid,revision,domain_id,scope_key,contract,
                      resource_key,concurrency_policy,anchor_at,next_fire_at,misfire,grace_ms,window_ms,batch_limit)
                    VALUES (?,?,?,'SYSTEM',?,'outbox','SERIAL_QUEUE',?,?,?,?,?,?)
                    """, disabled.scan.pid, revision, domain, disabled.scan.contract(),
                    Timestamp.from(anchor), Timestamp.from(anchor), misfire.name(),
                    limits.grace().toMillis(), limits.window().toMillis(), limits.batch());
            return new Target(disabled.scan, revision);
        });
    }

    private Instant now() {
        return db.queryForObject("SELECT clock_timestamp()", Timestamp.class).toInstant();
    }

    private record Cursor(Instant anchor, Instant next, Misfire policy, Limits limits) {}

    private Cursor cursor(Target target) {
        return db.queryForObject("""
                SELECT anchor_at,next_fire_at,misfire,grace_ms,window_ms,batch_limit
                FROM ab_schedule_cursor WHERE domain_id=? AND task_pid=? AND revision=? AND contract=?
                  AND resource_key='outbox' AND concurrency_policy='SERIAL_QUEUE' FOR UPDATE
                """, (rs,i) -> new Cursor(rs.getTimestamp(1).toInstant(), rs.getTimestamp(2).toInstant(),
                Misfire.valueOf(rs.getString(3)), new Limits(Duration.ofMillis(rs.getLong(4)),
                Duration.ofMillis(rs.getLong(5)),rs.getInt(6))),
                domain, target.scan.pid, target.revision, target.scan.contract());
    }

    public Target setEnabled(Target expected, boolean enabled) {
        return guarded(enabled ? Operation.ENABLE : Operation.DISABLE, expected, null, () -> {
            lock(expected, "cluster", !enabled);
            cursor(expected);
            long revision = change(expected, enabled);
            db.update("UPDATE ab_schedule_cursor SET revision=? WHERE task_pid=?", revision, expected.scan.pid);
            return new Target(expected.scan, revision);
        });
    }

    /** Discovery is advisory. Lock and revalidate every candidate inside tick(). */
    public List<Target> due() {
        return db.query("""
                SELECT c.task_pid,c.revision FROM ab_schedule_cursor c
                JOIN ab_scheduled_task d ON d.pid=c.task_pid AND d.definition_revision=c.revision
                WHERE c.domain_id=? AND d.scheduler_type='cluster' AND d.enabled
                  AND c.next_fire_at<=statement_timestamp() AND c.task_pid IN (?,?)
                ORDER BY c.next_fire_at,c.task_pid LIMIT 2
                """, (rs,i) -> new Target(Scan.POLL.pid.equals(rs.getString(1)) ? Scan.POLL : Scan.RECONCILE,
                rs.getLong(2)),domain,Scan.POLL.pid,Scan.RECONCILE.pid);
    }

    public List<UUID> tick(Target target) {
        try {
            return guarded(Operation.TICK, target, null, () -> {
                long period = lock(target, "cluster", true, true);
                var cursor = cursor(target);
                var plan = new Interval(cursor.anchor, period).project(cursor.next, now(), cursor.policy, cursor.limits);
                plan.omitted().ifPresent(o -> db.update("""
                        INSERT INTO ab_schedule_omission(task_pid,revision,start_at,until_at,reason)
                        VALUES (?,?,?,?,?)
                        """, target.scan.pid,target.revision,Timestamp.from(o.from()),Timestamp.from(o.until()),o.reason().name()));
                var refs = plan.ticks().stream().map(at -> enqueue(target, at, null)).toList();
                Instant next = plan.next().orElseThrow();
                if (next.isAfter(cursor.next))
                    db.update("UPDATE ab_schedule_cursor SET next_fire_at=? WHERE task_pid=?", Timestamp.from(next),target.scan.pid);
                return refs;
            });
        } catch (DefinitionBusy busy) {
            // TransactionTemplate has rolled back. Rediscover from the durable cursor
            // on the next poll without assuming that the competing writer succeeded.
            return List.of();
        }
    }

    public UUID manual(Target target, Manual request) {
        Objects.requireNonNull(request);
        return guarded(Operation.MANUAL, target, request, () -> {
            lock(target, "cluster", true);
            cursor(target);
            var prior = db.query("""
                    SELECT work_ref,actor,request_digest FROM ab_schedule_trigger
                    WHERE domain_id=? AND scope_key='SYSTEM' AND task_pid=? AND request_id=?
                    """, (rs,i) -> {
                if (!request.actor.equals(rs.getString(2)) || !request.digest.equals(rs.getString(3)))
                    throw new IllegalStateException("Manual request identity conflict");
                return rs.getObject(1, UUID.class);
            },domain,target.scan.pid,request.requestId);
            return prior.isEmpty() ? enqueue(target,null,request) : prior.getFirst();
        });
    }

    private UUID enqueue(Target target, Instant fire, Manual manual) {
        long position = db.queryForObject("""
                UPDATE ab_schedule_group SET tail=tail+1
                WHERE domain_id=? AND scope_key='SYSTEM' AND resource_key='outbox'
                  AND concurrency_policy='SERIAL_QUEUE' RETURNING tail
                """,Long.class,domain);
        UUID ref = UUID.randomUUID();
        db.update("""
                INSERT INTO ab_schedule_trigger(work_ref,domain_id,scope_key,task_pid,revision,contract,
                    fire_at,request_id,actor,request_digest,timeout_ms)
                VALUES (?,?,'SYSTEM',?,?,?,?,?,?,?,
                    (SELECT timeout_ms FROM ab_scheduled_task WHERE pid=?))
                """,ref,domain,target.scan.pid,target.revision,target.scan.contract(),
                fire == null ? null : Timestamp.from(fire),manual == null ? null : manual.requestId,
                manual == null ? null : manual.actor,manual == null ? null : manual.digest,target.scan.pid);
        db.update("""
                INSERT INTO ab_schedule_work(work_ref,domain_id,scope_key,resource_key,position_no)
                VALUES (?,?,'SYSTEM','outbox',?)
                """,ref,domain,position);
        return ref;
    }
}

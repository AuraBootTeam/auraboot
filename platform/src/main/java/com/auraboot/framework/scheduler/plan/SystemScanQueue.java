package com.auraboot.framework.scheduler.plan;

import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

import static com.auraboot.framework.scheduler.plan.SystemScanScheduleStore.*;

/**
 * SYSTEM outbox scan queue. Lock order is group, head, business admission proof.
 * A started scan may have performed I/O and cannot be retried on lease expiry.
 * The token fences this queue only. Outbox effects need independent delivery fencing.
 */
public final class SystemScanQueue {
    public enum Action { CLAIM, START, RENEW, COMPLETE, QUARANTINE, RESOLVE, PROJECT }
    public enum Outcome { SUCCEEDED, FAILED, CANCELLED }
    public record Resolution(UUID evidence, Outcome outcome) {
        public Resolution { Objects.requireNonNull(evidence); Objects.requireNonNull(outcome); }
    }
    public record Check(UUID domain, UUID incarnation, UUID ref, Target target, long attempt,
                        Action action, Resolution resolution) {}

    /** Only trusted host code may supply this. Lock current authority until commit.
     * RESOLVE also requires independent proof of quiescence and the exact outcome for this attempt. */
    @FunctionalInterface
    public interface Authority {
        void verify(Connection writer, Check check) throws SQLException;
    }

    public record Claim(UUID ref, long attempt, UUID token) {
        @Override public String toString() { return "Claim[" + ref + ", attempt=" + attempt + "]"; }
    }

    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final UUID domain;
    private final UUID incarnation;
    private final Authority authority;
    private final long leaseMs;

    public SystemScanQueue(DataSource writer, UUID domain, UUID incarnation, Duration lease, Authority authority) {
        db = new JdbcTemplate(writer);
        tx = new TransactionTemplate(new DataSourceTransactionManager(writer));
        tx.setTimeout(8);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        this.domain = Objects.requireNonNull(domain);
        this.incarnation = Objects.requireNonNull(incarnation);
        this.authority = Objects.requireNonNull(authority);
        leaseMs = lease.toMillis();
        if (leaseMs < 1 || leaseMs > 60000) throw new IllegalArgumentException("Invalid scan lease");
    }

    private record Head(UUID ref, long position, Target target, String state, long attempt,
                        boolean started, boolean expired, long timeoutMs) {}

    private <T> T transaction(java.util.function.Supplier<T> work) {
        if (TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("Independent queue transaction required");
        return tx.execute(status -> {
            db.execute("SET LOCAL lock_timeout = '2s'");
            return work.get();
        });
    }

    private <T> Optional<T> atHead(Function<Head,T> action) {
        return transaction(() -> {
            var positions = db.queryForList("""
                    SELECT retired_through+1 FROM ab_schedule_group
                    WHERE domain_id=? AND scope_key='SYSTEM' AND resource_key='outbox'
                      AND concurrency_policy='SERIAL_QUEUE' AND retired_through<tail FOR UPDATE
                    """,Long.class,domain);
            if (positions.isEmpty()) return Optional.empty();
            Head head = db.queryForObject("""
                    SELECT w.work_ref,w.position_no,t.task_pid,t.revision,t.contract,w.state,w.attempt,
                           w.started_at IS NOT NULL,w.lease_until<=clock_timestamp(),t.timeout_ms
                    FROM ab_schedule_work w JOIN ab_schedule_trigger t USING(work_ref)
                    WHERE w.domain_id=? AND w.scope_key='SYSTEM' AND w.resource_key='outbox'
                      AND w.position_no=? FOR UPDATE OF w
                    """,(rs,i) -> {
                String pid = rs.getString(3);
                Scan scan = Scan.POLL.pid.equals(pid) ? Scan.POLL : Scan.RECONCILE;
                if (!scan.pid.equals(pid) || !scan.contract().equals(rs.getString(5)) || rs.getLong(10)<1)
                    throw new IllegalStateException("Unreviewed scan head");
                return new Head(rs.getObject(1,UUID.class),rs.getLong(2),new Target(scan,rs.getLong(4)),
                        rs.getString(6),rs.getLong(7),rs.getBoolean(8),rs.getBoolean(9),rs.getLong(10));
            },domain,positions.getFirst());
            return Optional.ofNullable(action.apply(head));
        });
    }

    private void verify(Head head, Action action, Resolution resolution) {
        var check = new Check(domain,incarnation,head.ref,head.target,
                action==Action.CLAIM ? head.attempt+1 : head.attempt,action,resolution);
        db.execute((ConnectionCallback<Void>) c -> {
            authority.verify(c,check);
            return null;
        });
    }

    public Optional<Claim> claim() {
        return atHead(head -> {
            if ("RUNNING".equals(head.state) && head.expired && head.started) {
                quarantine(head);
                return null;
            }
            if (!"PENDING".equals(head.state) &&
                    !("RUNNING".equals(head.state) && head.expired && !head.started)) return null;
            verify(head,Action.CLAIM,null);
            UUID token = UUID.randomUUID();
            requireOne(db.update("""
                    UPDATE ab_schedule_work SET state='RUNNING',attempt=attempt+1,owner_incarnation=?,
                        claim_token=?,lease_until=clock_timestamp() + ? * interval '1 millisecond'
                    WHERE work_ref=? AND started_at IS NULL AND
                        (state='PENDING' OR (state='RUNNING' AND lease_until<=clock_timestamp()))
                    """,incarnation,token,leaseMs,head.ref));
            return new Claim(head.ref,head.attempt+1,token);
        });
    }

    private static void requireOne(int changed) {
        if (changed!=1) throw new IllegalStateException("Stale scan authority");
    }

    private void quarantine(Head head) {
        verify(head,Action.QUARANTINE,null);
        requireOne(db.update("""
                UPDATE ab_schedule_work SET state='UNKNOWN' WHERE work_ref=? AND state='RUNNING'
                AND started_at IS NOT NULL AND lease_until<=clock_timestamp()
                """,head.ref));
    }

    private static final String OWNED = """
             WHERE work_ref=? AND attempt=? AND owner_incarnation=? AND claim_token=?
               AND state='RUNNING' AND lease_until>clock_timestamp()
            """;

    /** Commit the start marker before leaving the queue. A lost response is ambiguous. */
    public Target start(Claim claim) {
        return atHead(head -> {
            if (!head.ref.equals(claim.ref) || head.started) throw new IllegalStateException("Not startable");
            verify(head,Action.START,null);
            requireOne(db.update("""
                    UPDATE ab_schedule_work SET started_at=statement_timestamp(),
                        lease_until=least(lease_until,statement_timestamp()+? * interval '1 millisecond')
                    """ + OWNED + " AND started_at IS NULL",head.timeoutMs,head.ref,claim.attempt,incarnation,claim.token));
            return head.target;
        }).orElseThrow();
    }

    /** A heartbeat cannot extend a scan past its accepted hard timeout. */
    public void renew(Claim claim) {
        atHead(head -> {
            if (!head.ref.equals(claim.ref)) throw new IllegalStateException("Wrong scan head");
            verify(head,Action.RENEW,null);
            requireOne(db.update("""
                    UPDATE ab_schedule_work SET lease_until=least(
                        clock_timestamp()+? * interval '1 millisecond',started_at+? * interval '1 millisecond')
                    """ + OWNED + " AND started_at IS NOT NULL",leaseMs,head.timeoutMs,
                    head.ref,claim.attempt,incarnation,claim.token));
            return true;
        }).orElseThrow();
    }

    /** Call only after a normally completed scan. Leave ambiguous outcomes to quarantine. */
    public void complete(Claim claim) {
        atHead(head -> {
            if (!head.ref.equals(claim.ref)) throw new IllegalStateException("Wrong scan head");
            verify(head,Action.COMPLETE,null);
            requireOne(db.update("""
                    UPDATE ab_schedule_work SET state='SUCCEEDED',finished_at=clock_timestamp()
                    """ + OWNED + " AND started_at IS NOT NULL",head.ref,claim.attempt,incarnation,claim.token));
            retire(head);
            return true;
        }).orElseThrow();
    }

    public void resolve(UUID ref, long attempt, Resolution resolution) {
        Objects.requireNonNull(resolution);
        atHead(head -> {
            if (!head.ref.equals(ref) || head.attempt!=attempt || !"UNKNOWN".equals(head.state))
                throw new IllegalStateException("Not the quarantined attempt");
            verify(head,Action.RESOLVE,resolution);
            requireOne(db.update("""
                    UPDATE ab_schedule_work SET state=?,resolution_ref=?,finished_at=clock_timestamp()
                    WHERE work_ref=? AND state='UNKNOWN' AND attempt=?
                    """,resolution.outcome.name(),resolution.evidence,ref,attempt));
            retire(head);
            return true;
        }).orElseThrow();
    }

    private void retire(Head head) {
        requireOne(db.update("""
                UPDATE ab_schedule_group SET retired_through=?
                WHERE domain_id=? AND scope_key='SYSTEM' AND resource_key='outbox' AND retired_through=?
                """,head.position,domain,head.position-1));
    }

    /** S4 snapshots only. Lock the authoritative rows so a delayed repair cannot regress a result. */
    public int repairResults(int limit) {
        if (limit<1 || limit>256) throw new IllegalArgumentException("Invalid projection batch");
        return transaction(() -> {
            var refs = db.queryForList("""
                    SELECT w.work_ref FROM ab_schedule_work w LEFT JOIN ab_schedule_result r USING(work_ref)
                    WHERE w.domain_id=? AND w.scope_key='SYSTEM' AND w.resource_key='outbox'
                      AND w.state IN ('UNKNOWN','SUCCEEDED','FAILED','CANCELLED')
                      AND (w.state,w.attempt,w.finished_at,w.resolution_ref) IS DISTINCT FROM
                          (r.state,r.attempt,r.finished_at,r.resolution_ref)
                    ORDER BY w.position_no LIMIT ? FOR UPDATE OF w SKIP LOCKED
                    """,UUID.class,domain,limit);
            if (!refs.isEmpty()) {
                db.execute((ConnectionCallback<Void>) c -> {
                    authority.verify(c,new Check(domain,incarnation,null,null,0,Action.PROJECT,null));
                    return null;
                });
                for (UUID ref : refs) requireOne(db.update("""
                        INSERT INTO ab_schedule_result(work_ref,state,attempt,finished_at,resolution_ref)
                        SELECT work_ref,state,attempt,finished_at,resolution_ref FROM ab_schedule_work WHERE work_ref=?
                        ON CONFLICT (work_ref) DO UPDATE SET state=excluded.state,attempt=excluded.attempt,
                            finished_at=excluded.finished_at,resolution_ref=excluded.resolution_ref
                        """,ref));
            }
            return refs.size();
        });
    }
}

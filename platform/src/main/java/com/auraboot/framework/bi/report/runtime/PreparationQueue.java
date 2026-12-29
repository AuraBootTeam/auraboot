package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.dataset.PreparationExchange;
import com.auraboot.framework.bi.report.dataset.PreparationExchange.*;

import jakarta.annotation.PreDestroy;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.*;
import java.util.concurrent.*;
import java.util.function.Supplier;

/**
 * Workers exchange immutable authorized slices only. No actor context or source access on workers.
 */
@Component
public class PreparationQueue {
    record Scope(long tenant, long env, long owner, String binding) {}

    record Key(UUID id, String digest, boolean hit) {}

    record Claim(long tenant, UUID id, String digest, int attempt, String payload) {}

    record Receipt(Page page, UUID worker, int attempts) {}

    private final UUID node = UUID.randomUUID();
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final TransactionTemplate tx;
    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final Semaphore slots = new Semaphore(2);

    public PreparationQueue(
            JdbcTemplate db, RunSecurity security, PlatformTransactionManager manager) {
        this.db = db;
        this.security = security;
        tx = new TransactionTemplate(manager);
        tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        tx.setTimeout(8);
    }

    private <T> T separate(Supplier<T> work) {
        return tx.execute(s -> work.get());
    }

    @PreDestroy
    void close() {
        pool.shutdownNow();
    }

    private void lock(long id) {
        db.query("select pg_advisory_xact_lock(?)", r -> {}, id);
    }

    // PostgreSQL jsonb reorders object members. Canonicalize recursively before deriving keys.
    private static final com.fasterxml.jackson.databind.ObjectReader CANONICAL =
            new com.fasterxml.jackson.databind.ObjectMapper()
                    .enable(
                            com.fasterxml.jackson.databind.DeserializationFeature
                                    .USE_BIG_DECIMAL_FOR_FLOATS)
                    .readerFor(Object.class);

    String canonical(Object value) {
        try {
            Object tree = CANONICAL.readValue(security.encode(value));
            return security.encode(tree);
        } catch (java.io.IOException ex) {
            throw new Problem(422, "PREP_ENCODING");
        }
    }

    List<Key> enqueue(Scope s, List<Task> tasks) {
        var inputs = tasks.stream().map(this::canonical).toList();
        require(
                inputs.stream().mapToLong(String::length).sum() <= 12000000,
                413,
                "PREP_EXCHANGE_LIMIT");
        return separate(
                () -> {
                    lock(s.tenant ^ 0x50455000L);
                    var keys = new ArrayList<Key>();
                    for (String input : inputs) {
                        String digest =
                                hash(
                                        "exchange-v1/"
                                                + s.tenant
                                                + "/"
                                                + s.env
                                                + "/"
                                                + s.owner
                                                + "/"
                                                + s.binding
                                                + "/"
                                                + input);
                        var existing =
                                db.query(
                                        "select id,state from ab_report_exchange where tenant_id=?"
                                                + " and env_id=? and owner_id=? and digest=? and"
                                                + " expires_at>now()",
                                        (r, i) ->
                                                new Key(
                                                        r.getObject(1, UUID.class),
                                                        digest,
                                                        r.getString(2).equals("DONE")),
                                        s.tenant,
                                        s.env,
                                        s.owner,
                                        digest);
                        if (!existing.isEmpty()) {
                            keys.add(existing.getFirst());
                            continue;
                        }
                        db.update(
                                "delete from ab_report_exchange where tenant_id=? and env_id=? and"
                                        + " owner_id=? and digest=? and expires_at<=now()",
                                s.tenant,
                                s.env,
                                s.owner,
                                digest);
                        UUID id = UUID.randomUUID();
                        db.update(
                                "insert into"
                                    + " ab_report_exchange(tenant_id,env_id,owner_id,id,digest,state,payload,expires_at)"
                                    + " values (?,?,?,?,?,'READY',?,now()+interval '1 hour')",
                                s.tenant,
                                s.env,
                                s.owner,
                                id,
                                digest,
                                security.protect(s.tenant, id, "input/" + digest, input));
                        keys.add(new Key(id, digest, false));
                    }
                    require(
                            db.queryForObject(
                                            "select count(*) from ab_report_exchange where"
                                                + " tenant_id=? and state in ('READY','RUNNING')",
                                            Long.class,
                                            s.tenant)
                                    <= 128,
                            429,
                            "PREP_QUEUE_FULL");
                    require(
                            db.queryForObject(
                                            "select"
                                                + " coalesce(sum(coalesce(pg_column_size(payload),0)::bigint+coalesce(pg_column_size(checkpoint),0)),0)"
                                                + " from ab_report_exchange where tenant_id=?",
                                            Long.class,
                                            s.tenant)
                                    <= 268435456,
                            413,
                            "PREP_STORAGE_LIMIT");
                    return keys;
                });
    }

    Claim claim() {
        return separate(
                () -> {
                    lock(0x50455001L);
                    db.update(
                            "update ab_report_exchange set"
                                + " state='FAILED',error_status=503,error_code='PREP_RETRIES',payload=null,expires_at=now()+interval"
                                + " '15 seconds' where state='RUNNING' and lease_until<=now() and"
                                + " attempt>=3");
                    return db
                            .query(
                                    """
WITH busy AS (SELECT tenant_id,count(*) n FROM ab_report_exchange WHERE state='RUNNING' AND lease_until>now() GROUP BY tenant_id),
candidate AS (
SELECT q.tenant_id,q.id FROM ab_report_exchange q LEFT JOIN busy b ON b.tenant_id=q.tenant_id
WHERE q.expires_at>now() AND (q.state='READY' OR (q.state='RUNNING' AND q.lease_until<=now()))
AND coalesce(b.n,0)<2 AND (SELECT coalesce(sum(n),0) FROM busy)<6
ORDER BY coalesce(b.n,0),q.created_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
UPDATE ab_report_exchange q SET worker=?,state='RUNNING',attempt=attempt+1,lease_until=now()+interval '12 seconds'
FROM candidate c WHERE q.tenant_id=c.tenant_id AND q.id=c.id
RETURNING q.tenant_id,q.id,q.digest,q.attempt,q.payload
""",
                                    (r, i) ->
                                            new Claim(
                                                    r.getLong(1),
                                                    r.getObject(2, UUID.class),
                                                    r.getString(3),
                                                    r.getInt(4),
                                                    r.getString(5)),
                                    node)
                            .stream()
                            .findFirst()
                            .orElse(null);
                });
    }

    boolean finish(Claim c, String output, Problem failure) {
        String state =
                output != null ? "DONE" : failure != null || c.attempt >= 3 ? "FAILED" : "READY";
        return separate(
                () -> {
                    lock(c.tenant ^ 0x50455000L);
                    if (output != null
                            && db.queryForObject(
                                                    "select"
                                                        + " coalesce(sum(coalesce(pg_column_size(payload),0)::bigint+coalesce(pg_column_size(checkpoint),0)),0)"
                                                        + " from ab_report_exchange where"
                                                        + " tenant_id=? and id<>?",
                                                    Long.class,
                                                    c.tenant,
                                                    c.id)
                                            + output.length()
                                    > 268435456L) {
                        return db.update(
                                        "update ab_report_exchange set"
                                            + " state='FAILED',error_status=413,error_code='PREP_STORAGE_LIMIT',payload=null,expires_at=now()+interval"
                                            + " '15 seconds' where tenant_id=? and id=? and"
                                            + " worker=? and attempt=? and state='RUNNING' and"
                                            + " lease_until>now()",
                                        c.tenant,
                                        c.id,
                                        node,
                                        c.attempt)
                                == 1;
                    }
                    return db.update(
                                    """
UPDATE ab_report_exchange SET state=?,checkpoint=?,payload=CASE WHEN ?='READY' THEN payload ELSE NULL END,
error_status=?,error_code=?,expires_at=CASE WHEN ?='FAILED' THEN now()+interval '15 seconds' ELSE expires_at END
WHERE tenant_id=? AND id=? AND worker=? AND attempt=? AND state='RUNNING' AND lease_until>now()
""",
                                    state,
                                    output,
                                    state,
                                    state.equals("FAILED")
                                            ? (failure == null ? 503 : failure.status)
                                            : null,
                                    state.equals("FAILED")
                                            ? (failure == null
                                                    ? "PREP_RETRIES"
                                                    : failure.getMessage())
                                            : null,
                                    state,
                                    c.tenant,
                                    c.id,
                                    node,
                                    c.attempt)
                            == 1;
                });
    }

    void process(Claim c) {
        String output;
        try {
            var task =
                    security.parse(
                            security.open(c.tenant, c.id, "input/" + c.digest, c.payload),
                            Task.class);
            var page =
                    separate(
                            () -> {
                                db.execute("set local statement_timeout='6s'");
                                db.execute("set local work_mem='4MB'");
                                return PreparationExchange.run(task, db, security::encode);
                            });
            String data = security.encode(page);
            require(data.length() <= 12000000, 413, "PREP_RESULT_LIMIT");
            output = security.protect(c.tenant, c.id, "result/" + c.digest, data);
        } catch (Problem p) {
            finish(c, null, p);
            return;
        } catch (RuntimeException ex) {
            finish(c, null, null);
            return;
        }
        finish(c, output, null);
    }

    @Scheduled(fixedDelayString = "${report.exchange.poll-ms:500}", initialDelay = 4000)
    public void poll() {
        // One non-locking idle probe instead of two transactions taking the
        // cluster lock. A positive hint never authorizes a claim. Both workers
        // still recheck limits, retries and leases under the original lock.
        if (slots.availablePermits() > 0 && hasWork()) dispatch();
    }

    boolean hasWork() {
        return Boolean.TRUE.equals(db.queryForObject(
                """
                SELECT EXISTS (SELECT 1 FROM ab_report_exchange WHERE
                    (state='READY' AND expires_at>now()) OR
                    (state='RUNNING' AND lease_until<=now() AND (expires_at>now() OR attempt>=3)))
                """, Boolean.class));
    }

    public void dispatch() {
        for (int i = 0; i < 2 && slots.tryAcquire(); i++) {
            pool.execute(
                    () -> {
                        try {
                            for (int k = 0; k < 16; k++) {
                                Claim c = claim();
                                if (c == null) break;
                                process(c);
                            }
                        } finally {
                            slots.release();
                        }
                    });
        }
    }

    @Scheduled(fixedDelay = 60000, initialDelay = 60000)
    public void expire() {
        db.update(
                "delete from ab_report_exchange where (tenant_id,id) in (select tenant_id,id from"
                        + " ab_report_exchange where expires_at<=now() limit 500)");
    }

    List<Receipt> await(Scope scope, List<Key> keys, long deadline) {
        var done = new HashMap<UUID, Receipt>();
        var pending = new LinkedHashMap<UUID, String>();
        keys.forEach(k -> pending.put(k.id, k.digest));
        while (!pending.isEmpty()) {
            require(System.nanoTime() < deadline, 503, "PREP_TIMEOUT");
            var params = new ArrayList<Object>(List.of(scope.tenant, scope.env, scope.owner));
            params.addAll(pending.keySet());
            String placeholders = String.join(",", Collections.nCopies(pending.size(), "?"));
            separate(
                    () -> {
                        db.query(
                                "select id,state,worker,attempt,error_status,error_code,checkpoint"
                                    + " from ab_report_exchange where tenant_id=? and env_id=? and"
                                    + " owner_id=? and state in ('DONE','FAILED') and id in ("
                                        + placeholders
                                        + ")",
                                (org.springframework.jdbc.core.RowCallbackHandler)
                                        r -> {
                                            if ("FAILED".equals(r.getString(2)))
                                                throw new Problem(r.getInt(5), r.getString(6));
                                            UUID id = r.getObject(1, UUID.class);
                                            var page =
                                                    security.parse(
                                                            security.open(
                                                                    scope.tenant,
                                                                    id,
                                                                    "result/" + pending.remove(id),
                                                                    r.getString(7)),
                                                            Page.class);
                                            done.put(
                                                    id,
                                                    new Receipt(
                                                            page,
                                                            r.getObject(3, UUID.class),
                                                            r.getInt(4)));
                                        },
                                params.toArray());
                        return true;
                    });
            if (!pending.isEmpty()) {
                dispatch();
                try {
                    Thread.sleep(75);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new Problem(503, "PREP_INTERRUPTED");
                }
            }
        }
        return keys.stream().map(k -> done.get(k.id)).toList();
    }
}

package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.report.dataset.InstanceLineage;
import com.auraboot.framework.bi.report.dataset.QualityPolicy;
import com.auraboot.framework.bi.report.dataset.ReportAudit;
import com.auraboot.framework.bi.report.layout.*;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;

import jakarta.annotation.PreDestroy;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

import org.springframework.dao.TransientDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;

@Component
@Slf4j
@RequiredArgsConstructor
public class RuntimeWorker {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final RunSecurity security;
    private final RunLedger ledger;
    private final ReportStorageService storage;
    private final DatasetEngine engine;
    private final com.auraboot.framework.behavior.service.AnalyticsReportUsageService usage;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private QualityPolicy qualityPolicy;

    private final UUID node = UUID.randomUUID();
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final ScheduledExecutorService pulse = Executors.newSingleThreadScheduledExecutor();
    private final Semaphore slots = new Semaphore(3);

    private final ScheduledExecutorService wake = Executors.newSingleThreadScheduledExecutor();
    private final Set<Ticket> submitted = ConcurrentHashMap.newKeySet();
    private final java.util.concurrent.atomic.AtomicBoolean pending =
            new java.util.concurrent.atomic.AtomicBoolean();
    private long lastTenant = Long.MIN_VALUE;

    @PreDestroy
    void close() {
        wake.shutdownNow();
        pool.shutdownNow();
        pulse.shutdownNow();
    }

    // Only key discovery spans tenants. Each subsequent query includes the tenant and the resource.
    @Scheduled(fixedDelayString = "${report.runtime.poll-ms:1500}", initialDelay = 4000)
    public void dispatch() {
        try {
            for (int i = 0; i < 8 && ledger.tick(); i++) {}
        } catch (RuntimeException e) {
            log.warn("Report trigger deferred: {}", e.getClass().getSimpleName());
        }
        drain();
    }

    // Coalesce bursts. Never run discovery on the lease heartbeat executor.
    private void signal(long delayMs) {
        if (!pending.compareAndSet(false, true)) return;
        try {
            wake.schedule(
                    () -> {
                        pending.set(false);
                        try {
                            drain();
                        } catch (RuntimeException e) {
                            log.warn("Report discovery deferred: {}", e.getClass().getSimpleName());
                        }
                    },
                    delayMs,
                    TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException stopped) {
            pending.set(false);
        }
    }

    private synchronized void drain() {
        if (slots.availablePermits() == 0 || pool.isShutdown()) return;
        for (var key : candidates(lastTenant)) {
            if (slots.availablePermits() == 0) break;
            if (launch(key) != null) lastTenant = key.tenant();
        }
    }

    // Alternate tenants and interleave each tenant's interactive and scheduled queues.
    // Discovery is advisory. claim() still fences competing nodes under the tenant lock.
    List<Ticket> candidates(long cursor) {
        return db.query(
                """
with busy as (
 select tenant_id,count(*) as active from ab_report_job
 where state='RUNNING' and lease_until>now() group by tenant_id
), lanes as (
 select tenant_id,id,ready_at,row_number() over(
 partition by tenant_id,(subscription_id is null) order by ready_at,id) as turn
 from ab_report_job where (state in ('QUEUED','WAIT_RETRY') and ready_at<=now())
 or (state='RUNNING' and lease_until<=now())
), due as (
 select tenant_id,id,row_number() over(partition by tenant_id order by turn,ready_at,id) as position
 from lanes
)
select tenant_id,id from due left join busy using(tenant_id)
where position+coalesce(active,0)<=2
order by position+coalesce(active,0),tenant_id<=?,tenant_id limit 12
""",
                (r, n) -> new Ticket(r.getLong(1), r.getObject(2, UUID.class)),
                cursor);
    }

    // Best effort after ledger commit. Polling remains the fallback for busy workers.
    public void expedite(View job) {
        if ("QUEUED".equals(job.state())) signal(2);
    }

    public View preview(UUID id) {
        var current = ledger.status(id);
        if (current.state().equals("QUEUED")) {
            var task = launch(new Ticket(actor().tenantId(), id));
            if (task != null)
                try {
                    task.get(6, TimeUnit.SECONDS);
                } catch (TimeoutException ignored) {
                    /* The same job continues in the background. */
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } catch (ExecutionException e) {
                    throw new Problem(503, "WORKER_UNAVAILABLE");
                }
        }
        return ledger.status(id);
    }

    private Future<?> launch(Ticket ticket) {
        if (!submitted.add(ticket)) return null;
        if (!slots.tryAcquire()) {
            submitted.remove(ticket);
            return null;
        }
        try {
            return pool.submit(
                    () -> {
                        Lease lease = null;
                        try {
                            lease = claim(ticket);
                            if (lease != null) execute(lease);
                        } catch (Exception e) {
                            log.warn(
                                    "Report job {} deferred: {}",
                                    ticket.id(),
                                    e.getClass().getSimpleName());
                        } finally {
                            MetaContext.clear();
                            submitted.remove(ticket);
                            slots.release();
                            if (lease != null) signal(0);
                        }
                    });
        } catch (RejectedExecutionException e) {
            submitted.remove(ticket);
            slots.release();
            throw e;
        }
    }

    Lease claim(Ticket ticket) {
        return tx.execute(
                s -> {
                    long t = ticket.tenant();
                    var id = ticket.id();
                    db.queryForList("select pg_advisory_xact_lock(?)", t ^ 0x525054L);
                    if (db.queryForObject(
                                    "select count(*) from ab_report_job where tenant_id=? and"
                                            + " state='RUNNING' and lease_until>now()",
                                    Integer.class,
                                    t)
                            >= 2) return null;
                    var leases =
                            db.query(
                                    """
update ab_report_job set state='RUNNING',stage=case when stage='MANUAL_RETRY' and state='QUEUED' then 'RECOVERING' else 'AUTH' end,fence=fence+1,lease_until=now()+interval '30 seconds',failure=null
where tenant_id=? and id=? and ((state in ('QUEUED','WAIT_RETRY') and ready_at<=now()) or (state='RUNNING' and lease_until<=now()))
returning run_id,format,fence,subscription_id is not null,stage='RECOVERING'
""",
                                    (r, i) ->
                                            new Lease(
                                                    ticket,
                                                    r.getObject(1, UUID.class),
                                                    r.getString(2),
                                                    r.getInt(3),
                                                    r.getBoolean(4),
                                                    r.getBoolean(5)),
                                    t,
                                    id);
                    if (leases.isEmpty()) return null;
                    var l = leases.getFirst();
                    db.update(
                            "update ab_report_attempt set ended_at=now(),outcome='LEASE_LOST' where"
                                    + " tenant_id=? and job_id=? and ended_at is null",
                            t,
                            id);
                    db.update(
                            "insert into ab_report_attempt(tenant_id,job_id,fence,worker)"
                                    + " values(?,?,?,?)",
                            t,
                            id,
                            l.fence(),
                            node);
                    return l;
                });
    }

    private static final String LIVE =
            " where tenant_id=? and id=? and fence=? and state='RUNNING' and"
                    + " lease_until>clock_timestamp()";

    private int update(Lease l, String sql, Object... args) {
        var p = new ArrayList<>(Arrays.asList(args));
        Collections.addAll(p, l.job().tenant(), l.job().id(), l.fence());
        return db.update("update ab_report_job set " + sql + LIVE, p.toArray());
    }

    private void stage(Lease l, String stage) {
        require(update(l, "stage=?", stage) == 1, 409, "FENCED");
    }

    // The transaction manager and async renderers may wrap a failed attempt.
    // Only unwrap transport wrappers. A domain or access failure stays terminal.
    static boolean retryable(Throwable failure) {
        for (int depth = 0; failure != null && depth < 8; depth++) {
            if (failure instanceof TransientDataAccessException
                    || failure instanceof UncheckedIOException
                    || failure instanceof java.sql.SQLTransientException) return true;
            if (!(failure instanceof CompletionException
                    || failure instanceof ExecutionException
                    || failure
                            instanceof org.springframework.transaction.TransactionSystemException))
                return false;
            failure = failure.getCause();
        }
        return false;
    }

    static String failureCode(Exception e, boolean retry) {
        if (e instanceof com.auraboot.framework.meta.exception.NamedQueryRateLimitException)
            return "QUERY_RATE_LIMIT";
        if (e instanceof Problem p) return p.getMessage();
        if (e instanceof AccessDeniedException) return "DENIED";
        if (e instanceof BusinessException) return "INPUT_INVALID";
        return retry ? "TRANSIENT" : "EXECUTION";
    }

    private void execute(Lease l) {
        long deadline = System.nanoTime() + TimeUnit.MINUTES.toNanos(3);
        var heartbeat =
                pulse.scheduleAtFixedRate(
                        () -> {
                            if (System.nanoTime() < deadline)
                                update(l, "lease_until=now()+interval '30 seconds'");
                            else
                                tx.executeWithoutResult(
                                        s -> {
                                            if (update(
                                                            l,
                                                            "state='FAILED',failure='DEADLINE',finished_at=now(),lease_until=null")
                                                    == 1) finish(l, "DEADLINE");
                                        });
                        },
                        8,
                        8,
                        TimeUnit.SECONDS);
        try {
            require(
                    l.fence() <= 3 || (l.fence() == 4 && l.subscription() && l.manual()),
                    409,
                    "ATTEMPT_LIMIT");
            var row =
                    db.queryForMap(
                            "select * from ab_report_run where tenant_id=? and id=?",
                            l.job().tenant(),
                            l.run());
            require(!Boolean.TRUE.equals(row.get("revoked")), 410, "REVOKED");
            var envelope =
                    security.parse(
                            security.open(
                                    l.job().tenant(),
                                    l.run(),
                                    "input",
                                    (String) row.get("request_body")),
                            Envelope.class);
            var a = envelope.actor();
            require(
                    a.tenantId() == l.job().tenant()
                            && a.memberId().equals(row.get("member_id"))
                            && a.userId().equals(row.get("user_id"))
                            && env(a) == (long) row.get("env_id"),
                    403,
                    "IDENTITY");
            MetaContext.runWithSnapshot(a, () -> perform(l, envelope, row.get("digest") != null));
        } catch (Exception e) {
            boolean retry = retryable(e);
            String code = failureCode(e, retry);
            log.warn(
                    "Report attempt {} fence {} failed with {} ({})",
                    l.job().id(),
                    l.fence(),
                    code,
                    e.getClass().getSimpleName());
            tx.executeWithoutResult(
                    s -> {
                        boolean again = retry && l.fence() < 3;
                        if (update(
                                        l,
                                        "state=?,failure=?,lease_until=null,ready_at=now()+interval"
                                            + " '5 seconds',finished_at=case when ? then null else"
                                            + " now() end",
                                        again ? "WAIT_RETRY" : "FAILED",
                                        code,
                                        again)
                                == 1) finish(l, code);
                    });
        } finally {
            heartbeat.cancel(false);
        }
    }

    private void finish(Lease l, String code) {
        db.update(
                "update ab_report_attempt set ended_at=now(),outcome=? where tenant_id=? and"
                        + " job_id=? and fence=?",
                code,
                l.job().tenant(),
                l.job().id(),
                l.fence());
    }

    private static void checkQuality(
            String mode, List<QualityPolicy.Rule> rules, ReportAudit audit) {
        if (audit != null)
            require(!ReportAudit.assess(mode, audit.reads(), rules).blocked(), 422, "DATA_QUALITY");
    }

    private void perform(Lease l, Envelope envelope, boolean sealed) {
        var c = envelope.input();
        var policy = envelope.policy();
        String observed = null;
        long t = l.job().tenant();
        UUID id = l.job().id();
        boolean file = !l.format().equals("view");
        ledger.access(ledger.status(id), file);
        if (!sealed) {
            stage(l, "COMPUTE");
            var entity = storage.findByPid(c.pid());
            require(
                    entity != null
                            && entity.getTenantId() == t
                            && (c.publication() != null || entity.getVersion() == c.revision()),
                    409,
                    "REVISION_CHANGED");
            JsonNode doc =
                    security.parse(
                            c.publication() == null
                                    ? entity.getDsl()
                                    : (String)
                                            ReportPublications.resolve(db, c, l.subscription())
                                                    .get("body"),
                            JsonNode.class);
            var trial = new DatasetEngine.Trial(entity.getCode(), doc, c.parameters(), null, null);
            String mode = doc.at("/layout/kind").asText();
            var rules =
                    qualityPolicy == null
                            ? List.<QualityPolicy.Rule>of()
                            : qualityPolicy.load(t, env(actor())).rules();
            var audit =
                    rules.stream().anyMatch(QualityPolicy.Rule::blocking)
                            ? new ReportAudit(false)
                            : null;
            PaperLayout.Plan plan;
            List<DatasetEngine.Source> inputs;
            InstanceLineage.InstanceSnapshot instances = null;
            ReaderProjection exploration = null;
            if ("block".equals(doc.at("/layout/kind").asText())) {
                var lineage = new InstanceLineage();
                var facts =
                        audit == null
                                ? engine.blocks(trial)
                                : audit.collect(() -> engine.blocks(trial));
                inputs = facts.preview().sources();
                if (c.publication() != null) exploration = ReaderProjection.project(doc, facts);
                checkQuality(mode, rules, audit);
                stage(l, "LAYOUT");
                plan =
                        com.auraboot.framework.bi.report.layout.BlockLayout.render(
                                doc,
                                facts,
                                hash(
                                        security.encode(
                                                List.of(
                                                        facts.preview().digest(),
                                                        facts.preview().sources(),
                                                        c))),
                                c.options(),
                                lineage);
                instances = lineage.freezeGroups(plan);
            } else {
                var lineage = new InstanceLineage();
                var calc =
                        (audit == null
                                        ? engine.calculate(trial, lineage)
                                        : audit.collect(() -> engine.calculate(trial, lineage)))
                                .preview();
                inputs = calc.sources();
                checkQuality(mode, rules, audit);
                stage(l, "LAYOUT");
                var opts =
                        c.options() == null ? new PaperLayout.Options(1, 0, 0, null) : c.options();
                plan =
                        PaperLayout.render(
                                doc,
                                calc.instances(),
                                hash(
                                        security.encode(
                                                List.of(
                                                        calc.digest(),
                                                        calc.sources(),
                                                        calc.instances(),
                                                        opts))),
                                opts);
                instances = lineage.freeze(plan);
            }
            if (c.publication() != null)
                require(OutputPolicy.satisfies(doc, plan.outputCharts()), 422, "CHART_REQUIRED");
            var allowed = new ArrayList<String>();
            doc.at("/policy/formats").forEach(f -> allowed.add(f.asText()));
            var source = doc.at("/datasets/0/source");
            String hash =
                    "analysis".equals(source.path("kind").asText())
                                    && doc.path("datasets").size() == 1
                            ? com.auraboot.framework.behavior.service.AnalyticsQueryFingerprint.of(
                                    source.path("query"))
                            : null;
            var data =
                    security.encode(
                            new Seal(
                                    plan,
                                    allowed,
                                    hash,
                                    exploration,
                                    instances,
                                    !inputs.isEmpty()
                                            && inputs.stream()
                                                    .allMatch(sourceRow -> sourceRow.rows() == 0)));
            String checkpoint = security.protect(t, l.run(), "plan", data);
            ledger.access(ledger.status(id), file);
            tx.executeWithoutResult(
                    s -> {
                        require(
                                db.update(
                                                """
update ab_report_run set sealed_at=now(),checkpoint=?,digest=?,pages=?
where tenant_id=? and id=? and not revoked and expires_at>now() and checkpoint is null
""",
                                                checkpoint,
                                                hash(data),
                                                plan.pages().size(),
                                                t,
                                                l.run())
                                        == 1,
                                410,
                                "SEAL_LOST");
                        stage(l, "SEALED");
                    });
        }
        String analysisHash = null;
        String artifact = null, checksum = null;
        Long count = null;
        if (file) {
            stage(l, "RENDER");
            var freeze = ledger.read(t, l.run());
            analysisHash = freeze.analysisHash();
            if (l.subscription() && policy != null && policy.rule() != null)
                observed = MetricWatch.value(freeze, policy.cell());
            require(freeze.formats().contains(l.format()), 403, "FORMAT_DISABLED");
            try {
                String mark =
                        c.publication() != null
                                        && Boolean.TRUE.equals(
                                                db.queryForObject(
                                                        "select exists(select 1 from"
                                                            + " ab_report_review where tenant_id=?"
                                                            + " and env_id=? and report_pid=? and"
                                                            + " expected=? and state='APPROVED')",
                                                        Boolean.class,
                                                        t,
                                                        env(actor()),
                                                        c.pid(),
                                                        c.publication() - 1))
                                ? "AuraBoot M"
                                        + actor().memberId()
                                        + " R"
                                        + c.publication()
                                        + " "
                                        + id.toString().substring(0, 8)
                                : null;
                byte[] bytes =
                        switch (l.format()) {
                            case "pdf" ->
                                    GridPdf.renderBatch(java.util.List.of(freeze.plan()), mark);
                            case "xlsx" -> GridWorkbook.render(freeze.plan(), mark);
                            case "json" ->
                                    security.encode(GridText.project(freeze.plan(), mark))
                                            .getBytes(java.nio.charset.StandardCharsets.UTF_8);
                            default ->
                                    throw new IllegalArgumentException("Unsupported report output");
                        };
                count = (long) bytes.length;
                checksum = hash(bytes);
                artifact =
                        security.protect(
                                t, id, l.format(), Base64.getEncoder().encodeToString(bytes));
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }
        ledger.access(ledger.status(id), file);
        String executed = analysisHash;
        publish(
                l,
                artifact,
                checksum,
                count,
                policy,
                observed,
                () -> {
                    if (executed != null) usage.exportedHash(c.pid(), executed, id, l.format());
                });
    }

    void publish(Lease l, String artifact, String checksum, Long count) {
        publish(l, artifact, checksum, count, null, null, () -> {});
    }

    private void publish(
            Lease l,
            String artifact,
            String checksum,
            Long count,
            Policy policy,
            String observed,
            Runnable onSuccess) {
        tx.executeWithoutResult(
                s -> {
                    var live =
                            db.queryForList(
                                    "select id from ab_report_run where tenant_id=? and id=? and"
                                            + " not revoked and expires_at>clock_timestamp() for"
                                            + " update",
                                    l.job().tenant(),
                                    l.run());
                    require(live.size() == 1, 410, "EXPIRED");
                    if (l.subscription()
                            && policy != null
                            && policy.rule() != null
                            && !matches(l, policy, observed)) {
                        require(
                                update(
                                                l,
                                                "state='CANCELLED',stage='CONDITION_SKIPPED',finished_at=now(),lease_until=null")
                                        == 1,
                                409,
                                "FENCE");
                        finish(l, "CONDITION_SKIPPED");
                        return;
                    }
                    require(
                            update(
                                            l,
                                            "state='SUCCEEDED',stage=?,artifact=?,checksum=?,byte_count=?,finished_at=now(),lease_until=null,delivered_at=case"
                                                + " when subscription_id is not null then now()"
                                                + " end",
                                            l.subscription() ? "DELIVERED" : "READY",
                                            artifact,
                                            checksum,
                                            count)
                                    == 1,
                            409,
                            "FENCED");
                    if (l.subscription())
                        db.update(
                                """
insert into ab_report_dispatch(tenant_id,job_id,channel)
select j.tenant_id,j.id,s.channel from ab_report_job j join ab_report_subscription s on s.tenant_id=j.tenant_id and s.id=j.subscription_id
where j.tenant_id=? and j.id=? and s.channel<>'INBOX' on conflict do nothing
""",
                                l.job().tenant(),
                                l.job().id());
                    finish(l, "SUCCEEDED");
                    onSuccess.run();
                });
    }

    private boolean matches(Lease lease, Policy policy, String raw) {
        var t = lease.job().tenant();
        var id = lease.job().id();
        var history =
                db.queryForList(
                        """
select j.id,j.observation,not r.revoked and r.expires_at>now() and r.scope_hash=current_run.scope_hash
and r.revision=current_run.revision usable
from ab_report_job target join ab_report_run current_run on current_run.tenant_id=target.tenant_id and current_run.id=target.run_id
join ab_report_job j on j.tenant_id=target.tenant_id and j.subscription_id=target.subscription_id and j.scheduled_at<target.scheduled_at
join ab_report_run r on r.tenant_id=j.tenant_id and r.id=j.run_id
where target.tenant_id=? and target.id=? order by j.scheduled_at desc limit 1
""",
                        t,
                        id);
        MetricWatch.Observation old = null;
        if (!history.isEmpty()) {
            var h = history.getFirst();
            if (Boolean.TRUE.equals(h.get("usable"))
                    && h.get("observation") instanceof String encrypted)
                old =
                        security.parse(
                                security.open(t, (UUID) h.get("id"), "signal", encrypted),
                                MetricWatch.Observation.class);
        }
        var result = MetricWatch.evaluate(policy, raw, old);
        require(
                update(
                                lease,
                                "observation=?",
                                security.protect(t, id, "signal", security.encode(result)))
                        == 1,
                409,
                "FENCE");
        return result.triggered();
    }
}

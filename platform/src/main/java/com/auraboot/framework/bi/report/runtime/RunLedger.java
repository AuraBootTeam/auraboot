package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.layout.PaperLayout;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.*;
import java.util.*;

@Service
@RequiredArgsConstructor
public class RunLedger {
    private final java.util.concurrent.atomic.AtomicLong lastTenant =
            new java.util.concurrent.atomic.AtomicLong(Long.MIN_VALUE);
    @org.springframework.beans.factory.annotation.Value("${report.retention.hours:24}")
    private int retentionHours = 24;
    private final JdbcTemplate db;
    private final RunSecurity security;

    private static final String COLUMNS =
            """
select r.id,j.id,r.report_pid,r.revision,j.state,j.stage,j.format,j.fence,j.failure,j.created_at,
r.sealed_at,r.expires_at,r.digest,r.pages,j.byte_count,j.checksum,j.subscription_id,j.scheduled_at,j.delivered_at,r.revoked,
cast(extract(epoch from (a.started_at-j.created_at))*1000 as bigint),
cast(extract(epoch from (j.finished_at-a.started_at))*1000 as bigint)
""";
    private static final String FROM = """
from ab_report_run r join ab_report_job j on j.tenant_id=r.tenant_id and j.run_id=r.id
left join ab_report_attempt a on a.tenant_id=j.tenant_id and a.job_id=j.id and a.fence=1
where r.tenant_id=? and r.member_id=? and r.user_id=? and r.env_id=?
""";

    private static final String VIEW = COLUMNS + FROM;
    // Keep point lookups job-driven even when a generic plan underestimates owner fan-out.
    // OFFSET 0 prevents flattening the correlated primary-key lookup into an owner-first join.
    private static final String POINT = """
from ab_report_job j
cross join lateral (
 select id,report_pid,revision,sealed_at,expires_at,digest,pages,revoked,scope_hash,request_body,
        member_id,user_id,env_id
 from ab_report_run where tenant_id=j.tenant_id and id=j.run_id offset 0
) r
left join ab_report_attempt a on a.tenant_id=j.tenant_id and a.job_id=j.id and a.fence=1
where j.tenant_id=? and r.member_id=? and r.user_id=? and r.env_id=?
""";
    static final String DOWNLOAD =
            COLUMNS + ", r.scope_hash, r.request_body " + POINT + " and j.id=?";

    static Instant time(Timestamp t) {
        return t == null ? null : t.toInstant();
    }

    private List<View> views(String filter, Object... args) {
        return lookup(VIEW, filter, args);
    }

    private List<View> lookup(String query, String filter, Object... args) {
        var a = actor();
        var values = new ArrayList<Object>(List.of(a.tenantId(), a.memberId(), a.userId(), env(a)));
        Collections.addAll(values, args);
        return db.query(
                query + " " + filter,
                (r, i) -> view(r),
                values.toArray());
    }

    private static View view(java.sql.ResultSet r) throws java.sql.SQLException {
        return new View(
                                r.getObject(1, UUID.class),
                                r.getObject(2, UUID.class),
                                r.getString(3),
                                r.getInt(4),
                                r.getString(5),
                                r.getString(6),
                                r.getString(7),
                                r.getInt(8),
                                r.getString(9),
                                time(r.getTimestamp(10)),
                                time(r.getTimestamp(11)),
                                time(r.getTimestamp(12)),
                                r.getString(13),
                                r.getObject(14, Integer.class),
                                r.getObject(15, Long.class),
                                r.getString(16),
                                r.getObject(17, UUID.class),
                                time(r.getTimestamp(18)),
                                time(r.getTimestamp(19)),
                                r.getBoolean(20), r.getObject(21, Long.class), r.getObject(22, Long.class));
    }

    public List<View> history(String pid) {
        // Check each execution once for the current actor. The history also contains
        // retired runs whose encrypted input has already been erased.
        var rows = views("and r.report_pid=? order by j.created_at desc limit 50", pid);
        var visible = new HashMap<List<?>, Boolean>();
        var result = new ArrayList<View>();
        for (var v : rows) {
            if (v.revoked() || !v.expiresAt().isAfter(Instant.now())) {
                result.add(retired(v));
            } else if (visible.computeIfAbsent(List.of(v.runId(), fileAccess(v)), ignored -> visible(v))) {
                result.add(v);
            }
        }
        return result;
    }

    private static View retired(View v) {
        return new View(v.runId(), v.jobId(), v.pid(), v.revision(), "CANCELLED", "CANCELLED",
                v.format(), 0, null, v.createdAt(), null, v.expiresAt(), null, null, null, null,
                v.subscriptionId(), null, null, v.revoked(), null, null);
    }

    private static boolean fileAccess(View v) {
        return v.subscriptionId() != null || !"view".equals(v.format());
    }

    private boolean visible(View v) {
        try {
            access(v, fileAccess(v));
            return true;
        } catch (Problem ex) {
            if (ex.status == 403 || ex.status == 404 || ex.status == 409 || ex.status == 410) return false;
            throw ex;
        }
    }

    // Ownership suffices for internal scheduling, never for returning job metadata.
    public View detail(UUID job) {
        var v = status(job);
        access(v, fileAccess(v));
        return v;
    }

    public View status(UUID job) {
        var matches = lookup(COLUMNS + POINT, "and j.id=?", job);
        require(matches.size() == 1, 404, "NOT_FOUND");
        return matches.getFirst();
    }

    // Recover the same occurrence once after automatic retries. Keep its seal, fence and delivery
    // key.
    @Transactional
    public UUID retryDelivery(UUID id) {
        var a = actor();
        var tenant = a.tenantId();
        var job = status(id);
        require(job.subscriptionId() != null, 409, "NOT_SUBSCRIBED");
        access(job, true);
        require(
                !db.queryForList(
                                """
select id from ab_report_subscription where tenant_id=? and env_id=? and member_id=? and user_id=? and id=? and not paused for update
""",
                                tenant,
                                env(a),
                                a.memberId(),
                                a.userId(),
                                job.subscriptionId())
                        .isEmpty(),
                409,
                "INACTIVE");
        lock(tenant);
        int changed;
        if ("SUCCEEDED".equals(job.state())) {
            changed =
                    db.update(
                            """
update ab_report_dispatch set state='QUEUED',next_at=now()
where tenant_id=? and job_id=? and state='FAILED' and attempts=3 and accepted_at is null
""",
                            tenant,
                            id);
        } else {
            quota(tenant);
            changed =
                    db.update(
                            """
update ab_report_job set state='QUEUED',stage='MANUAL_RETRY',ready_at=now(),finished_at=null
where tenant_id=? and id=? and state='FAILED' and failure='TRANSIENT' and fence=3 and delivered_at is null
""",
                            tenant,
                            id);
        }
        require(changed == 1, 409, "NOT_RETRYABLE");
        return id;
    }

    private void quota(long tenant) {
        require(
                db.queryForObject(
                                "select count(*) from ab_report_job where tenant_id=? and state in"
                                        + " ('QUEUED','RUNNING','WAIT_RETRY')",
                                Integer.class,
                                tenant)
                        < 32,
                429,
                "QUEUE_FULL");
    }

    private void lock(long tenant) {
        db.queryForList("select pg_advisory_xact_lock(?)", tenant ^ 0x525054L);
    }

    private String admit(Command cmd, boolean schedule) {
        require(
                cmd != null
                        && cmd.pid() != null
                        && cmd.pid().matches("[A-Za-z0-9]{26}")
                        && cmd.revision() > 0,
                422,
                "REPORT_REVISION");
        require(security.encode(cmd).length() <= 65536, 413, "PARAMETERS");
        String scope = security.scope(cmd, schedule, schedule);
        if (cmd.publication() != null) return scope;
        require(
                Boolean.TRUE.equals(
                        db.queryForObject(
                                "select exists(select 1 from ab_report where tenant_id=? and pid=?"
                                        + " and version=? and dsl->>'version'='2.1.0' and"
                                        + " dsl->'layout'->>'kind' in ('cellGrid','block'))",
                                Boolean.class,
                                actor().tenantId(),
                                cmd.pid(),
                                cmd.revision())),
                409,
                "REVISION_CHANGED");
        return scope;
    }

    @Transactional
    public UUID submit(Command cmd, String token) {
        return submit(cmd, token, false);
    }

    @Transactional
    public UUID submit(Command cmd, String token, boolean reuse) {
        return submit(cmd, token, reuse, false);
    }

    @Transactional
    public UUID submit(Command cmd, String token, boolean reuse, boolean opening) {
        var a = actor();
        long t = a.tenantId();
        lock(t);
        String k = "p_" + key(token), fingerprint = hash(security.encode(cmd));
        var found =
                views(
                        """
and j.format='view' and (r.request_key=? or exists(select 1 from ab_report_reuse x
where x.tenant_id=r.tenant_id and x.run_id=r.id and x.request_key=?))
""",
                        k,
                        k);
        if (!found.isEmpty()) {
            var view = found.getFirst();
            require(
                    fingerprint.equals(
                            db.queryForObject(
                                    "select fingerprint from ab_report_run where tenant_id=? and"
                                            + " id=?",
                                    String.class,
                                    t,
                                    view.runId())),
                    409,
                    "IDEMPOTENCY_CONFLICT");
            access(view, false);
            return view.jobId();
        }
        String scope = admit(cmd, false);
        var input = security.capture(cmd, "view");
        // A reader, an embed and a dashboard can open the same publication together.
        // Only automatic opens opt into the short window. Explicit reruns stay fresh.
        if (reuse || (opening && cmd.publication() != null)) {
            var previous =
                    views(
                            """
and r.report_pid=? and r.fingerprint=? and r.scope_hash=? and j.format='view'
and not r.revoked and r.expires_at>now() and j.subscription_id is null
and ((? and j.state='SUCCEEDED' and r.sealed_at>now()-interval '60 seconds')
  or (? and j.state in ('QUEUED','RUNNING','SUCCEEDED') and r.created_at>now()-interval '2 seconds'))
order by r.created_at desc limit 1 for share of r
""",
                            cmd.pid(),
                            fingerprint,
                            scope,
                            reuse,
                            cmd.publication() != null);
            if (!previous.isEmpty()) {
                var sealed = previous.getFirst();
                Envelope old = null;
                try {
                    old = access(sealed, false);
                } catch (Problem ex) {
                    if (!"SOURCE_CHANGED".equals(ex.getMessage())) throw ex;
                }
                if (old != null && old.sourceStamp().equals(input.sourceStamp())) {
                    db.update(
                            "insert into"
                                + " ab_report_reuse(tenant_id,env_id,user_id,member_id,request_key,run_id)"
                                + " values(?,?,?,?,?,?)",
                            t,
                            env(a),
                            a.userId(),
                            a.memberId(),
                            k,
                            sealed.runId());
                    return sealed.jobId();
                }
            }
        }
        quota(t);
        return insert(input, k, fingerprint, scope, null, null);
    }

    private UUID insert(
            Envelope input,
            String key,
            String fingerprint,
            String scope,
            UUID subscription,
            Timestamp scheduled) {
        var a = input.actor();
        var cmd = input.input();
        String format = input.format();
        UUID run = UUID.randomUUID();
        long t = a.tenantId();
        String body = security.protect(t, run, "input", security.encode(input));
        db.update(
                """
insert into ab_report_run(tenant_id,member_id,user_id,env_id,id,report_pid,revision,request_key,fingerprint,scope_hash,request_body,expires_at)
values(?,?,?,?,?,?,?,?,?,?,?,now()+?*interval '1 hour')
""",
                t,
                a.memberId(),
                a.userId(),
                env(a),
                run,
                cmd.pid(),
                cmd.revision(),
                key,
                fingerprint,
                scope,
                body,
                retentionHours);
        db.update(
                "insert into"
                    + " ab_report_job(tenant_id,id,run_id,format,request_key,subscription_id,scheduled_at)"
                    + " values(?,?,?,?,?,?,?)",
                t,
                run,
                run,
                format,
                "base",
                subscription,
                scheduled);
        return run;
    }

    Envelope access(View v, boolean export) {
        require(!v.revoked() && v.expiresAt().isAfter(Instant.now()), 410, "EXPIRED");
        var a = actor();
        var row =
                db.queryForMap(
                        "select scope_hash,request_body from ab_report_run where tenant_id=? and"
                                + " id=?",
                        a.tenantId(),
                        v.runId());
        return validate(v, export, row.get("scope_hash"), (String) row.get("request_body"));
    }

    private Envelope validate(View v, boolean export, Object saved, String body) {
        var a = actor();
        var input =
                security.parse(
                        security.open(
                                a.tenantId(), v.runId(), "input", body),
                        Envelope.class);
        authorize(v, export, saved, input);
        return input;
    }

    private void authorize(View v, boolean export, Object saved, Envelope input) {
        var a = actor();
        require(
                security.sourceStamp(a.tenantId(), input.codes()).equals(input.sourceStamp()),
                403,
                "SOURCE_CHANGED");
        require(
                security.scope(input.input(), export, v.subscriptionId() != null).equals(saved),
                403,
                "SCOPE_CHANGED");
    }

    Seal read(long t, UUID run) {
        var row =
                db.queryForMap(
                        "select checkpoint,digest from ab_report_run where tenant_id=? and id=? and"
                                + " not revoked and expires_at>now()",
                        t,
                        run);
        var data = security.open(t, run, "plan", (String) row.get("checkpoint"));
        require(hash(data).equals(row.get("digest")), 410, "INTEGRITY");
        return security.parse(data, Seal.class);
    }

    /** Produce a marked print copy only for an authorized, bounded publication snapshot. */
    public byte[] print(UUID run) throws java.io.IOException {
        var v = status(run);
        require(v.runId().equals(run), 404, "NOT_FOUND");
        var command = access(v, v.subscriptionId() != null).input();
        require(command.publication() != null, 403, "PUBLICATION_UNAVAILABLE");
        var directory =
                (ReportDirectory.Access)
                        ReportPublications.resolve(db, command, false).get("directory");
        require(directory.place().print(), 403, "DIRECTORY_DENIED");
        require(
                v.state().equals("SUCCEEDED") && v.pages() != null && v.pages() > 0,
                409,
                "NOT_SEALED");
        require(v.pages() <= 100, 422, "PRINT_LIMIT");
        String mark =
                "AuraBoot M"
                        + actor().memberId()
                        + " R"
                        + command.publication()
                        + " "
                        + run.toString().substring(0, 8);
        return com.auraboot.framework.bi.report.layout.GridPdf.renderBatch(
                List.of(read(actor().tenantId(), run).plan()), mark);
    }

    public boolean verify(UUID run) {
        var v = status(run);
        require(v.runId().equals(run), 404, "NOT_FOUND");
        access(v, v.subscriptionId() != null);
        require(v.state().equals("SUCCEEDED"), 409, "NOT_SEALED");
        return true;
    }

    public ReaderProjection exploration(UUID run) {
        verify(run);
        var result = read(actor().tenantId(), run).exploration();
        require(result != null, 404, "NOT_FOUND");
        return result;
    }

    public PaperLayout.Plan page(UUID run, int page) {
        var v = status(run);
        require(v.runId().equals(run), 404, "NOT_FOUND");
        access(v, v.subscriptionId() != null);
        require(v.state().equals("SUCCEEDED"), 409, "NOT_SEALED");
        require(v.pages() != null && page > 0 && page <= v.pages(), 422, "PAGE");
        var seal = read(actor().tenantId(), run);
        var plan = seal.plan();
        return new PaperLayout.Plan(
                plan.width(),
                plan.height(),
                plan.left(),
                plan.right(),
                plan.top(),
                plan.bottom(),
                plan.headerHeight(),
                plan.footerHeight(),
                plan.scale(),
                plan.repeat(),
                v.digest(),
                List.of(plan.pages().get(page - 1)),
                plan.imprint(),
                null,
                plan.outputCharts(), seal.noData());
    }

    @Transactional
    public View export(UUID run, String output, String token) {
        long t = actor().tenantId();
        // Do not serialize policy reads or checkpoint decryption with worker claims.
        var before = owned(run);
        var v = before.job();
        require(v.runId().equals(run), 404, "NOT_FOUND");
        validate(v, true, before.scope(), before.body());
        require(v.state().equals("SUCCEEDED") && v.digest() != null, 409, "NOT_SEALED");
        String k = "e_" + key(token);
        var formats = read(t, run).formats();
        lock(t);
        require(before.equals(owned(run)), 409, "RESULT_CHANGED");
        var found = lookup(COLUMNS + POINT, "and j.run_id=? and j.request_key=?", run, k);
        if (!found.isEmpty()) {
            require(found.getFirst().format().equals(output), 409, "IDEMPOTENCY_CONFLICT");
            return found.getFirst();
        }
        require(
                formats.contains("json".equals(output) ? output : format(output)),
                403,
                "FORMAT_DISABLED");
        quota(t);
        UUID id = UUID.randomUUID();
        db.update(
                "insert into ab_report_job(tenant_id,id,run_id,format,request_key)"
                        + " values(?,?,?,?,?)",
                t,
                id,
                run,
                output,
                k);
        return status(id);
    }

    private record Snapshot(View job, String scope, String body) {}

    // Fetch only the job and its seal here. The large column is read after the live check.
    private Snapshot owned(UUID id) {
        var a = actor();
        var rows = db.query(DOWNLOAD, (r, i) ->
                new Snapshot(view(r), r.getString("scope_hash"), r.getString("request_body")),
                a.tenantId(), a.memberId(), a.userId(), env(a), id);
        require(rows.size() == 1, 404, "NOT_FOUND");
        var snapshot = rows.getFirst();
        var job = snapshot.job();
        require(!job.revoked() && job.expiresAt().isAfter(Instant.now()), 410, "EXPIRED");
        return snapshot;
    }

    private Snapshot snapshot(UUID id) {
        var snapshot = owned(id);
        var job = snapshot.job();
        require("SUCCEEDED".equals(job.state()) && job.checksum() != null, 409, "NOT_READY");
        return snapshot;
    }

    public record Annotation(int page, String kind, String text) {}

    public record Comment(int page, String kind, String text, boolean mine, Instant created) {}

    @org.springframework.transaction.annotation.Transactional
    public List<Comment> discussion(UUID job, Annotation note) {
        var row = owned(job);
        var view = row.job();
        var cmd = validate(view, false, row.scope(), row.body()).input();
        require(
                cmd.publication() != null
                        && view.pages() != null
                        && "SUCCEEDED".equals(view.state()),
                403,
                "PUBLISHED_ONLY");
        var a = actor();
        long t = a.tenantId();
        if (note != null) {
            require(validNote(note, view.pages()), 422, "ANNOTATION");
            var id = UUID.randomUUID();
            db.update(
                    """
insert into ab_report_annotation(tenant_id,env_id,report_pid,revision,publication,id,member_id,page,kind,content)
values(?,?,?,?,?,?,?,?,?,?)
""",
                    t,
                    env(a),
                    cmd.pid(),
                    cmd.revision(),
                    cmd.publication(),
                    id,
                    a.memberId(),
                    note.page(),
                    note.kind(),
                    security.protect(t, id, "annotation", note.text().strip()));
        }
        return db.query(
                """
select id,page,kind,content,member_id,created_at from ab_report_annotation
where tenant_id=? and env_id=? and report_pid=? and revision=? and publication=?
order by created_at desc,id limit 50
""",
                (rs, n) ->
                        new Comment(
                                rs.getInt(2),
                                rs.getString(3),
                                security.open(
                                        t,
                                        rs.getObject(1, UUID.class),
                                        "annotation",
                                        rs.getString(4)),
                                rs.getLong(5) == a.memberId(),
                                rs.getTimestamp(6).toInstant()),
                t,
                env(a),
                cmd.pid(),
                cmd.revision(),
                cmd.publication());
    }

    static boolean validNote(Annotation n, int pages) {
        return n.page() > 0
                && n.page() <= pages
                && n.kind() != null
                && Set.of("NOTE", "CONCLUSION").contains(n.kind())
                && n.text() != null
                && !n.text().isBlank()
                && n.text().length() <= 1000;
    }

    public record Follow(String phase, String resolution) {}

    @Transactional
    public MetricWatch.Observation follow(UUID id, Follow input) {
        var t = actor().tenantId();
        var snapshot = snapshot(id);
        validate(snapshot.job(), true, snapshot.scope(), snapshot.body());
        String previous =
                db.queryForObject(
                        "select observation from ab_report_job where tenant_id=? and id=? for"
                            + " update",
                        String.class,
                        t,
                        id);
        var result = observation(id).advance(input.phase(), input.resolution());
        require(
                db.update(
                                "update ab_report_job set observation=? where tenant_id=? and id=?"
                                    + " and observation=?",
                                security.protect(t, id, "signal", security.encode(result)),
                                t,
                                id,
                                previous)
                        == 1,
                409,
                "STALE_ALERT");
        return result;
    }

    public MetricWatch.Observation observation(UUID id) {
        var row = owned(id);
        validate(row.job(), true, row.scope(), row.body());
        var t = actor().tenantId();
        String encrypted =
                db.queryForObject(
                        "select observation from ab_report_job where tenant_id=? and id=?",
                        String.class,
                        t,
                        id);
        require(encrypted != null, 404, "NOT_FOUND");
        return security.parse(
                security.open(t, id, "signal", encrypted), MetricWatch.Observation.class);
    }

    public File download(UUID id) {
        long start = System.nanoTime();
        var before = snapshot(id);
        var v = before.job();
        var input = validate(v, true, before.scope(), before.body());
        long tenant = actor().tenantId();
        long checked = System.nanoTime();
        var artifact =
                db.execute(
                        (org.springframework.jdbc.core.ConnectionCallback<Artifact>)
                                connection -> {
                                    long acquired = System.nanoTime();
                                    try (var statement =
                                            connection.prepareStatement(
                                                    "select artifact from ab_report_job where"
                                                        + " tenant_id=? and id=? and"
                                                        + " state='SUCCEEDED' and checksum=?")) {
                                        statement.setLong(1, tenant);
                                        statement.setObject(2, id);
                                        statement.setString(3, v.checksum());
                                        try (var result = statement.executeQuery()) {
                                            require(result.next(), 410, "UNAVAILABLE");
                                            return new Artifact(acquired, result.getString(1));
                                        }
                                    }
                                });
        long read = System.nanoTime();
        var bytes = Base64.getDecoder().decode(security.open(tenant, id, v.format(), artifact.encrypted()));
        require(
                v.bytes() != null && bytes.length == v.bytes() && hash(bytes).equals(v.checksum()),
                410,
                "INTEGRITY");
        long verified = System.nanoTime();
        // Reuse only this request's decoded envelope. Re-read ownership, expiry and live grants.
        var after = snapshot(id);
        require(before.equals(after), 409, "RESULT_CHANGED");
        authorize(after.job(), true, after.scope(), input);
        require(v.expiresAt().isAfter(Instant.now()), 410, "EXPIRED");
        if (v.subscriptionId() != null)
            db.update(
                    "update ab_report_job set opened_at=now() where tenant_id=? and id=? and"
                        + " opened_at is null",
                    tenant,
                    id);
        var diagnostic = DownloadTiming.measure(start, checked, artifact.acquired(), read, verified, System.nanoTime());
        LOG.info(
                "report.download job={} env={} revision={} bytes={} queueMs={} processingMs={}"
                    + " stages={}",
                id,
                env(actor()),
                v.revision(),
                bytes.length,
                v.queueMs(),
                v.processingMs(),
                diagnostic.header());
        return new File(v.format(), bytes, diagnostic, exportName(title(input.input()), v));
    }

    private String title(Command command) {
        var a = actor();
        // Never name historical files after a newer draft.
        var names =
                command.publication() == null
                        ? db.queryForList(
                                "select dsl->>'title' from ab_report where tenant_id=? and pid=?"
                                    + " and version=? and not deleted_flag",
                                String.class,
                                a.tenantId(),
                                command.pid(),
                                command.revision())
                        : db.queryForList(
                                """
                        select title from ab_report_publication
                        where tenant_id=? and env_id=? and report_pid=? and revision=? and generation=?
                        """,
                                String.class,
                                a.tenantId(),
                                env(a),
                                command.pid(),
                                command.revision(),
                                command.publication());
        return names.size() == 1 ? names.getFirst() : null;
    }

    static String exportName(String title, View v) {
        String base = Objects.toString(title, "").replaceAll("[^\\p{L}\\p{N} _()-]+", "_").strip();
        if (base.isBlank() || base.matches("_+")) base = "Report";
        if (base.codePointCount(0, base.length()) > 40)
            base = base.substring(0, base.offsetByCodePoints(0, 40));
        String stamp = java.time.format.DateTimeFormatter.ofPattern("uuuuMMdd-HHmmss", Locale.ROOT)
                .withZone(ZoneOffset.UTC).format(v.createdAt());
        return base + "_v" + v.revision() + "_" + stamp + "Z_"
                + v.jobId().toString().replace("-", "").substring(0, 12) + "." + v.format();
    }

    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(RunLedger.class);
    private record Artifact(long acquired, String encrypted) {}

    @Transactional
    public View cancel(UUID id, int fence) {
        var v = detail(id);
        if ("CANCELLED".equals(v.state())) return v;
        cancelActive(v.runId(), id, fence, null);
        return status(id);
    }

    void cancelActive(UUID runId, UUID id, int fence, String expected) {
        // Lock in the same order as sealing and revocation.
        if (runId.equals(id))
            db.queryForList(
                    "select id from ab_report_run where tenant_id=? and id=? for update",
                    actor().tenantId(),
                    id);
        long t = actor().tenantId();
        require(
                db.update(
                                """
update ab_report_job set state='CANCELLED',stage='CANCELLED',finished_at=now(),lease_until=null
where tenant_id=? and id=? and fence=? and state in ('QUEUED','RUNNING','WAIT_RETRY')
and state=coalesce(?::text,state)
""",
                                t,
                                id,
                                fence,
                                expected)
                        == 1,
                409,
                "JOB_CHANGED");
        if (runId.equals(id))
            db.update(
                    "update ab_report_run set checkpoint=null,digest=null,pages=null,sealed_at=null"
                            + " where tenant_id=? and id=?",
                    t,
                    id);
        db.update(
                "update ab_report_attempt set ended_at=now(),outcome='CANCELLED' where tenant_id=?"
                        + " and job_id=? and ended_at is null",
                t,
                id);
    }

    @Transactional
    public void revoke(UUID id) {
        var v = status(id);
        require(v.runId().equals(id), 404, "NOT_FOUND");
        var t = actor().tenantId();
        db.update(
                "update ab_report_run set revoked=true,checkpoint=null,request_body='' where"
                        + " tenant_id=? and id=?",
                t,
                id);
        db.update(
                """
update ab_report_job set artifact=null,observation=null,state=case when finished_at is null then 'CANCELLED' else state end,
finished_at=coalesce(finished_at,now()),lease_until=null where tenant_id=? and run_id=?
""",
                t,
                id);
        db.update(
                "update ab_report_attempt set ended_at=now(),outcome='REVOKED' where tenant_id=?"
                    + " and job_id in (select id from ab_report_job where tenant_id=? and run_id=?)"
                    + " and ended_at is null",
                t,
                t,
                id);
    }

    // Use the downstream local day, including DST transitions. A newer failed
    // attempt blocks the day even if a previous delivery succeeded.
    static final String READY =
            """
not exists (select 1 from unnest(s.upstream_ids) as dep(id) where not coalesce((
 select j.state='SUCCEEDED' and j.delivered_at is not null and not r.revoked
 from ab_report_job j join ab_report_run r on r.tenant_id=j.tenant_id and r.id=j.run_id
 where j.tenant_id=s.tenant_id and j.subscription_id=dep.id
 and r.member_id=s.member_id and r.env_id=s.env_id and r.user_id=s.user_id
 and j.scheduled_at >= date_trunc('day',s.next_at at time zone s.zone_id) at time zone s.zone_id
 and j.scheduled_at < (date_trunc('day',s.next_at at time zone s.zone_id) + interval '1 day') at time zone s.zone_id
 order by j.scheduled_at desc limit 1),false))
""";
    private static final String READY_NOW = READY.replace("s.next_at", "now()");

    static List<UUID> dependencies(List<UUID> ids) {
        if (ids == null) return List.of();
        require(
                ids.size() <= 8
                        && ids.stream().noneMatch(Objects::isNull)
                        && new HashSet<>(ids).size() == ids.size(),
                422,
                "UPSTREAM_LIST");
        return List.copyOf(ids);
    }

    public List<Subscription> subscriptions(String pid) {
        var a = actor();
        return db.query(
                """
select id,report_pid,revision,format,zone_id,cron,next_at,paused,weekdays_only,holidays::text,upstream_ids,catch_up,coalesce(next_at<=now(),false) and not
"""
                        + READY
                        + """
,channel,department from ab_report_subscription s
where tenant_id=? and member_id=? and user_id=? and env_id=? and report_pid=? order by created_at desc
""",
                (r, i) ->
                        new Subscription(
                                r.getObject(1, UUID.class),
                                r.getString(2),
                                r.getInt(3),
                                r.getString(4),
                                r.getString(5),
                                r.getString(6),
                                time(r.getTimestamp(7)),
                                r.getBoolean(8),
                                r.getBoolean(9),
                                Arrays.asList(security.parse(r.getString(10), String[].class)),
                                Arrays.asList((UUID[]) r.getArray(11).getArray()),
                                r.getBoolean(12),
                                r.getBoolean(13),
                                r.getString(14),
                                r.getString(15)),
                a.tenantId(),
                a.memberId(),
                a.userId(),
                env(a),
                pid);
    }

    @Transactional
    public UUID schedule(Schedule s, String token) {
        var a = actor();
        long t = a.tenantId();
        lock(t);
        String k = key(token), fp = hash(security.encode(s));
        var rows =
                db.queryForList(
                        "select id,fingerprint from ab_report_subscription where tenant_id=? and"
                                + " member_id=? and user_id=? and env_id=? and request_key=?",
                        t,
                        a.memberId(),
                        a.userId(),
                        env(a),
                        k);
        if (!rows.isEmpty()) {
            require(fp.equals(rows.getFirst().get("fingerprint")), 409, "IDEMPOTENCY_CONFLICT");
            return (UUID) rows.getFirst().get("id");
        }
        String scope = admit(s.input(), true);
        require(
                s.zone() != null
                        && s.zone().length() <= 80
                        && ((s.cron() == null) != (s.firstAt() == null)),
                422,
                "SCHEDULE_TIME");
        MetricWatch.validate(s.policy());
        var holidays = s.holidays() == null ? List.<LocalDate>of() : s.holidays();
        require(
                s.cron() != null || (!s.weekdaysOnly() && holidays.isEmpty() && !s.catchUp()),
                422,
                "SINGLE_CALENDAR");
        var upstreams = dependencies(s.upstreams());
        for (var upstream : upstreams)
            require(
                    Boolean.TRUE.equals(
                            db.queryForObject(
                                    """
select exists(select 1 from ab_report_subscription where tenant_id=? and env_id=? and user_id=? and member_id=? and id=? and next_at is not null)
""",
                                    Boolean.class,
                                    t,
                                    env(a),
                                    a.userId(),
                                    a.memberId(),
                                    upstream)),
                    422,
                    "UPSTREAM_UNAVAILABLE");
        Instant now = Instant.now(),
                next = calendar(s.cron(), s.zone(), now, s.weekdaysOnly(), holidays, s.policy());
        if (s.cron() == null) next = s.firstAt();
        require(
                next != null
                        && !next.isBefore(now.minusSeconds(60))
                        && next.isBefore(now.plus(Duration.ofDays(730))),
                422,
                "SCHEDULE_TIME");
        require(
                db.queryForObject(
                                "select count(*) from ab_report_subscription where tenant_id=? and"
                                        + " member_id=? and next_at is not null",
                                Integer.class,
                                t,
                                a.memberId())
                        < 32,
                429,
                "SCHEDULE_LIMIT");
        UUID id = UUID.randomUUID();
        db.update(
                """
insert into ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at,weekdays_only,holidays,upstream_ids,catch_up,channel,department,keep_files)
values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb,?::uuid[],?,?,?,?)
""",
                t,
                a.memberId(),
                a.userId(),
                env(a),
                id,
                s.input().pid(),
                k,
                fp,
                s.input().revision(),
                scope,
                security.protect(
                        t,
                        id,
                        "schedule",
                        security.encode(
                                security.capture(s.input(), format(s.format()))
                                        .withPolicy(s.policy()))),
                s.format(),
                s.zone(),
                s.cron(),
                Timestamp.from(next),
                s.weekdaysOnly(),
                security.encode(holidays.stream().map(LocalDate::toString).toList()),
                "{" + String.join(",", upstreams.stream().map(UUID::toString).toList()) + "}",
                s.catchUp(),
                Objects.toString(s.channel(), "INBOX"),
                s.department(),
                s.policy() == null ? null : s.policy().keep());
        return id;
    }

    public void pause(UUID id, boolean value) {
        var a = actor();
        require(
                db.update(
                                "update ab_report_subscription set paused=? where id=? and"
                                    + " tenant_id=? and user_id=? and member_id=? and env_id=? and"
                                    + " next_at is not null",
                                value,
                                id,
                                a.tenantId(),
                                a.userId(),
                                a.memberId(),
                                env(a))
                        == 1,
                404,
                "NOT_FOUND");
    }

    @Transactional
    public boolean tick() {
        var due =
                db.queryForList(
                        """
select * from ab_report_subscription s where not paused and next_at<=now() and
"""
                                + READY
                                + """

and not exists(select 1 from ab_report_job j where j.tenant_id=s.tenant_id and j.subscription_id=s.id and j.finished_at is null)
and (select count(*) from ab_report_job where tenant_id=s.tenant_id and finished_at is null)<32
order by tenant_id<=?,tenant_id,next_at,id limit 1 for update skip locked
""",
                        lastTenant.get());
        if (due.isEmpty()) return false;
        var row = due.getFirst();
        long t = (Long) row.get("tenant_id");
        UUID id = (UUID) row.get("id");
        lastTenant.set(t);
        Timestamp at = (Timestamp) row.get("next_at");
        lock(t);
        quota(t);
        Envelope input;
        try {
            input =
                    security.parse(
                            security.open(t, id, "schedule", (String) row.get("request_body")),
                            Envelope.class);
            require(
                    input.actor().tenantId() == t
                            && input.actor().memberId().equals(row.get("member_id"))
                            && input.actor().userId().equals(row.get("user_id"))
                            && input.codes() != null,
                    403,
                    "SCHEDULE_IDENTITY");
        } catch (RuntimeException e) {
            db.update(
                    "update ab_report_subscription set paused=true where tenant_id=? and id=?",
                    t,
                    id);
            return true;
        }
        Instant now = Instant.now();
        Instant since =
                Boolean.TRUE.equals(row.get("catch_up"))
                        ? Collections.max(List.of(at.toInstant(), now.minus(Duration.ofDays(1))))
                        : now;
        Instant next;
        try {
            var days =
                    Arrays.stream(security.parse(row.get("holidays").toString(), String[].class))
                            .map(LocalDate::parse)
                            .toList();
            next =
                    calendar(
                            (String) row.get("cron"),
                            (String) row.get("zone_id"),
                            since,
                            (boolean) row.get("weekdays_only"),
                            days,
                            input.policy());
        } catch (Problem ex) {
            db.update(
                    "update ab_report_subscription set paused=true where tenant_id=? and id=?",
                    t,
                    id);
            return true;
        }
        // Replaying a cursor after a lost acknowledgement must also advance it.
        if (!Boolean.TRUE.equals(
                db.queryForObject(
                        "select exists(select 1 from ab_report_job where tenant_id=? and"
                                + " subscription_id=? and scheduled_at=?)",
                        Boolean.class,
                        t,
                        id,
                        at))) {
            insert(
                    input,
                    "s_" + id + "_" + at.toInstant(),
                    (String) row.get("fingerprint"),
                    (String) row.get("scope_hash"),
                    id,
                    at);
        }
        db.update(
                "update ab_report_subscription set next_at=? where tenant_id=? and id=?",
                next == null ? null : Timestamp.from(next),
                t,
                id);
        return true;
    }

    @Transactional
    public UUID compensate(UUID id, String token) {
        var a = actor();
        long tenant = a.tenantId();
        String request = "c_" + key(token);
        var rows =
                db.queryForList(
                        "select *, "
                                + READY_NOW
                                + " as ready from ab_report_subscription s where s.tenant_id=? and"
                                + " s.member_id=? and s.user_id=? and s.env_id=? and s.id=? and"
                                + " s.next_at is not null for update of s",
                        tenant,
                        a.memberId(),
                        a.userId(),
                        env(a),
                        id);
        require(rows.size() == 1, 404, "SUBSCRIPTION");
        var row = rows.getFirst();
        lock(tenant);
        var replay = views("and r.request_key=?", request);
        if (!replay.isEmpty()) {
            var job = replay.getFirst();
            require(id.equals(job.subscriptionId()), 409, "IDEMPOTENCY_CONFLICT");
            access(job, true);
            return job.jobId();
        }
        require(Boolean.TRUE.equals(row.get("ready")), 409, "UPSTREAM_PENDING");
        require(
                db.queryForObject(
                                "select count(*) from ab_report_job where tenant_id=? and"
                                        + " subscription_id=? and finished_at is null",
                                Integer.class,
                                tenant,
                                id)
                        == 0,
                409,
                "SUBSCRIPTION_BUSY");
        var original =
                security.parse(
                        security.open(tenant, id, "schedule", (String) row.get("request_body")),
                        Envelope.class);
        String scope = admit(original.input(), true);
        require(
                scope.equals(row.get("scope_hash"))
                        && security.sourceStamp(tenant, original.codes())
                                .equals(original.sourceStamp()),
                403,
                "SCOPE_CHANGED");
        quota(tenant);
        return insert(
                security.capture(original.input(), original.format()).withPolicy(original.policy()),
                request,
                hash(id.toString()),
                scope,
                id,
                Timestamp.from(Instant.now()));
    }

    public record Attempt(int number, Instant startedAt, Instant endedAt, String outcome) {}

    public List<Attempt> attempts(UUID job) {
        detail(job);
        return db.query(
                "select fence,started_at,ended_at,outcome from ab_report_attempt where tenant_id=?"
                        + " and job_id=? order by fence",
                (r, i) ->
                        new Attempt(
                                r.getInt(1),
                                time(r.getTimestamp(2)),
                                time(r.getTimestamp(3)),
                                r.getString(4)),
                actor().tenantId(),
                job);
    }

    public void unsubscribe(UUID id) {
        var a = actor();
        require(
                db.update(
                                "update ab_report_subscription set"
                                    + " paused=true,next_at=null,request_body='' where tenant_id=?"
                                    + " and member_id=? and user_id=? and env_id=? and id=?",
                                a.tenantId(),
                                a.memberId(),
                                a.userId(),
                                env(a),
                                id)
                        == 1,
                404,
                "NOT_FOUND");
    }
}

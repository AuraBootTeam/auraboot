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
    private final JdbcTemplate db;
    private final RunSecurity security;

    private static final String VIEW =
            """
select r.id,j.id,r.report_pid,r.revision,j.state,j.stage,j.format,j.fence,j.failure,j.created_at,
r.sealed_at,r.expires_at,r.digest,r.pages,j.byte_count,j.checksum,j.subscription_id,j.scheduled_at,j.delivered_at,r.revoked
from ab_report_run r join ab_report_job j on j.tenant_id=r.tenant_id and j.run_id=r.id
where r.tenant_id=? and r.member_id=? and r.user_id=? and r.env_id=?
""";

    static Instant time(Timestamp t) {
        return t == null ? null : t.toInstant();
    }

    private List<View> views(String filter, Object... args) {
        var a = actor();
        var values = new ArrayList<Object>(List.of(a.tenantId(), a.memberId(), a.userId(), env(a)));
        Collections.addAll(values, args);
        return db.query(
                VIEW + " " + filter,
                (r, i) ->
                        new View(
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
                                r.getBoolean(20)),
                values.toArray());
    }

    public List<View> history(String pid) {
        return views("and r.report_pid=? order by j.created_at desc limit 50", pid);
    }

    public View status(UUID job) {
        var matches = views("and j.id=?", job);
        require(matches.size() == 1, 404, "NOT_FOUND");
        return matches.getFirst();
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
        var a = actor();
        long t = a.tenantId();
        lock(t);
        String k = "p_" + key(token), fingerprint = hash(security.encode(cmd));
        var found = views("and r.request_key=? and j.format='view'", k);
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
        quota(t);
        return insert(security.capture(cmd, "view"), k, fingerprint, scope, null, null);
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
values(?,?,?,?,?,?,?,?,?,?,?,now()+interval '24 hours')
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
                body);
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
        var saved = row.get("scope_hash");
        var input =
                security.parse(
                        security.open(
                                a.tenantId(), v.runId(), "input", (String) row.get("request_body")),
                        Envelope.class);
        require(
                security.sourceStamp(a.tenantId(), input.codes()).equals(input.sourceStamp()),
                403,
                "SOURCE_CHANGED");
        require(
                security.scope(input.input(), export, v.subscriptionId() != null).equals(saved),
                403,
                "SCOPE_CHANGED");
        return input;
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

    public PaperLayout.Plan page(UUID run, int page) {
        var v = status(run);
        require(v.runId().equals(run), 404, "NOT_FOUND");
        access(v, v.subscriptionId() != null);
        require(v.state().equals("SUCCEEDED"), 409, "NOT_SEALED");
        require(v.pages() != null && page > 0 && page <= v.pages(), 422, "PAGE");
        var plan = read(actor().tenantId(), run).plan();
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
                plan.imprint());
    }

    @Transactional
    public View export(UUID run, String output, String token) {
        long t = actor().tenantId();
        lock(t);
        var v = status(run);
        require(v.runId().equals(run), 404, "NOT_FOUND");
        access(v, true);
        require(v.state().equals("SUCCEEDED") && v.digest() != null, 409, "NOT_SEALED");
        String k = "e_" + key(token);
        var found = views("and r.id=? and j.request_key=?", run, k);
        if (!found.isEmpty()) {
            require(found.getFirst().format().equals(output), 409, "IDEMPOTENCY_CONFLICT");
            return found.getFirst();
        }
        require(read(t, run).formats().contains(format(output)), 403, "FORMAT_DISABLED");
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

    public File download(UUID id) {
        var v = status(id);
        access(v, true);
        require("SUCCEEDED".equals(v.state()) && v.checksum() != null, 409, "NOT_READY");
        long t = actor().tenantId();
        var body =
                db.queryForObject(
                        "select artifact from ab_report_job where tenant_id=? and id=?",
                        String.class,
                        t,
                        id);
        var bytes = Base64.getDecoder().decode(security.open(t, id, v.format(), body));
        require(hash(bytes).equals(v.checksum()), 410, "INTEGRITY");
        access(status(id), true);
        return new File(v.format(), bytes);
    }

    @Transactional
    public View cancel(UUID id, int fence) {
        var v = status(id);
        if ("CANCELLED".equals(v.state())) return v;
        // Lock in the same order as sealing and revocation.
        if (v.runId().equals(id))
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
""",
                                t,
                                id,
                                fence)
                        == 1,
                409,
                "JOB_CHANGED");
        if (v.runId().equals(id))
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
        return status(id);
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
update ab_report_job set artifact=null,state=case when finished_at is null then 'CANCELLED' else state end,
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

    public List<Subscription> subscriptions(String pid) {
        var a = actor();
        return db.query(
                """
select id,report_pid,revision,format,zone_id,cron,next_at,paused from ab_report_subscription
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
                                r.getBoolean(8)),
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
        Instant now = Instant.now(), next = next(s.cron(), s.zone(), now);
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
insert into ab_report_subscription(tenant_id,member_id,user_id,env_id,id,report_pid,request_key,fingerprint,revision,scope_hash,request_body,format,zone_id,cron,next_at)
values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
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
                        security.encode(security.capture(s.input(), format(s.format())))),
                s.format(),
                s.zone(),
                s.cron(),
                Timestamp.from(next));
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
select * from ab_report_subscription s where not paused and next_at<=now()
and not exists(select 1 from ab_report_job j where j.tenant_id=s.tenant_id and j.subscription_id=s.id and j.finished_at is null)
and (select count(*) from ab_report_job where tenant_id=s.tenant_id and finished_at is null)<32
order by next_at limit 1 for update skip locked
""");
        if (due.isEmpty()) return false;
        var row = due.getFirst();
        long t = (Long) row.get("tenant_id");
        UUID id = (UUID) row.get("id");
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
        var next = next((String) row.get("cron"), (String) row.get("zone_id"), Instant.now());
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

    public record Attempt(int number, Instant startedAt, Instant endedAt, String outcome) {}

    public List<Attempt> attempts(UUID job) {
        status(job);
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

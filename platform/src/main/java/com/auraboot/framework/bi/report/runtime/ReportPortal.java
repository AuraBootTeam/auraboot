package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.permission.service.UserPermissionService;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportPortal {
    private final ReportRetention retention;
    private final JdbcTemplate db;
    private final ReportPublications publications;
    private final RunSecurity security;
    private final UserPermissionService permissions;

    @Schema(name = "ReportPortalTask")
    public record Task(
            String pid,
            String title,
            int revision,
            String state,
            String format,
            Instant createdAt,
            Instant nextAt,
            Instant expiresAt,
            Delivery delivery) {}

    public record Delivery(
            UUID job,
            String channel,
            int attempts,
            String reason,
            Instant receipt,
            boolean retryable,
            Instant opened,
            boolean watched) {}

    static Delivery delivery(
            UUID job,
            String channel,
            int attempts,
            String state,
            String failure,
            Instant receipt,
            boolean active,
            boolean external) {
        return delivery(
                job, channel, attempts, state, failure, receipt, active, external, null, false);
    }

    static Delivery delivery(
            UUID job,
            String channel,
            int attempts,
            String state,
            String failure,
            Instant receipt,
            boolean active,
            boolean external,
            Instant opened,
            boolean watched) {
        boolean failed = "FAILED".equals(state);
        String reason =
                "DENIED".equals(state)
                        ? "DENIED"
                        : !failed
                                ? null
                                : external
                                        ? "CHANNEL"
                                        : "TRANSIENT".equals(failure)
                                                ? "TRANSIENT"
                                                : "DEADLINE".equals(failure)
                                                        ? "DEADLINE"
                                                        : "EXECUTION";
        return new Delivery(
                job,
                channel,
                attempts,
                reason,
                receipt,
                active && failed && attempts == 3 && (external || "TRANSIENT".equals(reason)),
                opened,
                watched);
    }

    public record Tasks(List<Task> items, boolean more) {}

    // Only activity summaries leave this endpoint. Opening content uses the normal scope checks.
    @Transactional(readOnly = true)
    public Tasks tasks(String kind, String query, int offset) {
        var a = actor();
        require(
                Set.of("runs", "exports", "subscriptions", "deliveries", "failures").contains(kind)
                        && offset >= 0
                        && offset <= 100000
                        && query.length() <= 120,
                422,
                "TASK_FILTER");
        boolean runs = "runs".equals(kind);
        boolean deliveries = kind.equals("deliveries") || kind.equals("failures");
        boolean schedules = deliveries || "subscriptions".equals(kind);
        require(
                runs
                        || (permissions.hasPermission(a.userId(), REPORT_EXPORT_EXECUTE)
                                && (!schedules
                                        || permissions.hasPermission(
                                                a.userId(), REPORT_SCHEDULE_MANAGE))),
                403,
                "DIRECTORY_DENIED");
        var titles = new HashMap<String, String>();
        String term = query.strip().toLowerCase(Locale.ROOT);
        for (var report : publications.catalog(null)) {
            if (!report.title().toLowerCase(Locale.ROOT).contains(term)) continue;
            if (!runs && (!report.place().export() || schedules && !report.place().schedule()))
                continue;
            titles.put(report.pid(), report.title());
        }
        if (titles.isEmpty()) return new Tasks(List.of(), false);
        String sql =
                deliveries
                        ? """
select r.report_pid,r.revision,coalesce(d.state,j.state),j.format,j.created_at,j.scheduled_at,
 j.id,s.channel,coalesce(d.attempts,j.fence),j.failure,
 case when s.channel='INBOX' then j.delivered_at else d.accepted_at end,
 not s.paused and not r.revoked and r.expires_at>now(), d.job_id is not null, r.expires_at,j.opened_at,j.observation is not null
from ab_report_run r join ab_report_job j on j.tenant_id=r.tenant_id and j.run_id=r.id
join ab_report_subscription s on s.tenant_id=j.tenant_id and s.id=j.subscription_id
left join ab_report_dispatch d on d.tenant_id=j.tenant_id and d.job_id=j.id
where true
"""
                                + (kind.equals("failures")
                                        ? " and coalesce(d.state,j.state) in ('FAILED','DENIED') "
                                        : "")
                        : schedules
                                ? """
select r.report_pid,r.revision,case when r.paused then 'PAUSED' else 'SCHEDULED' end,r.format,r.created_at,r.next_at
from ab_report_subscription r where r.next_at is not null
"""
                                : """
select r.report_pid,r.revision,case when r.revoked or r.expires_at<=now() then 'EXPIRED' else j.state end,
j.format,j.created_at,null::timestamptz,r.expires_at
from ab_report_run r join ab_report_job j on j.tenant_id=r.tenant_id and j.run_id=r.id
"""
                                        + (runs
                                                ? " where j.format='view' "
                                                : " where j.format<>'view' ");
        sql +=
                """
and r.tenant_id=? and r.env_id=? and r.user_id=? and r.member_id=?
and r.report_pid=any(string_to_array(?,','))
order by 5 desc,
"""
                        + (schedules && !deliveries ? "r.id" : "j.id")
                        + " desc limit 21 offset ?";
        var items =
                db.query(
                        sql,
                        (r, i) ->
                                new Task(
                                        r.getString(1),
                                        titles.get(r.getString(1)),
                                        r.getInt(2),
                                        r.getString(3),
                                        r.getString(4),
                                        r.getTimestamp(5).toInstant(),
                                        RunLedger.time(r.getTimestamp(6)),
                                        schedules
                                                ? null
                                                : RunLedger.time(r.getTimestamp("expires_at")),
                                        deliveries
                                                ? delivery(
                                                        r.getObject(7, UUID.class),
                                                        r.getString(8),
                                                        r.getInt(9),
                                                        r.getString(3),
                                                        r.getString(10),
                                                        RunLedger.time(r.getTimestamp(11)),
                                                        r.getBoolean(12),
                                                        r.getBoolean(13),
                                                        RunLedger.time(r.getTimestamp(15)),
                                                        r.getBoolean(16))
                                                : null),
                        a.tenantId(),
                        env(a),
                        a.userId(),
                        a.memberId(),
                        String.join(",", titles.keySet()),
                        offset);
        return new Tasks(items.stream().limit(20).toList(), items.size() > 20);
    }

    @Schema(name = "ReportPortalChange")
    public record Change(
            String action,
            String pid,
            Boolean favorite,
            String folder,
            Integer revision,
            String kind,
            String subject,
            Boolean export,
            Boolean entry,
            Boolean schedule,
            Boolean print,
            Boolean share) {}

    public record Personal(
            String pid,
            boolean favorite,
            Instant seen,
            String title,
            int revision,
            String folder) {}

    record Visit(String pid, boolean favorite, Instant seen) {}

    static List<Personal> visibleVisits(
            List<Visit> visits, List<ReportPublications.Reader> catalog) {
        var allowed = new HashMap<String, ReportPublications.Reader>();
        for (var report : catalog) allowed.put(report.pid(), report);
        var result = new ArrayList<Personal>();
        for (var visit : visits) {
            var report = allowed.get(visit.pid());
            if (report == null) continue;
            result.add(
                    new Personal(
                            report.pid(),
                            visit.favorite(),
                            visit.seen(),
                            report.title(),
                            report.revision(),
                            report.place().folder()));
        }
        return List.copyOf(result);
    }

    public List<Personal> personal() {
        var a = actor();
        var visits =
                db.query(
                        "select report_pid,favorite,last_seen from ab_report_personal where"
                            + " tenant_id=? and env_id=? and member_id=? and (favorite or last_seen"
                            + " is not null) order by last_seen desc nulls last,report_pid",
                        (r, n) ->
                                new Visit(
                                        r.getString(1),
                                        r.getBoolean(2),
                                        r.getTimestamp(3) == null
                                                ? null
                                                : r.getTimestamp(3).toInstant()),
                        a.tenantId(),
                        env(a),
                        a.memberId());
        return visits.isEmpty() ? List.of() : visibleVisits(visits, publications.catalog(null));
    }

    public ReportRetention.Manifest prune(String token) {
        var a = actor();
        return retention.prune(a.tenantId(), env(a), token);
    }

    public Map<String, Object> admin() {
        var a = actor();
        return Map.of(
                "retention",
                retention.inventory(a.tenantId(), env(a)),
                "folders",
                db.queryForList(
                        "select"
                            + " folder,revision,kind,concat_ws(',',subject,nullif(array_to_string(additional_subjects,','),''))"
                            + " subject,allow_export,allow_entry,allow_schedule,allow_print,allow_share"
                            + " from ab_report_folder where tenant_id=? and env_id=? order by"
                            + " folder",
                        a.tenantId(),
                        env(a)),
                "reports",
                db.queryForList(
                        """
select h.pid,h.title,coalesce(d.folder,'') folder,coalesce(d.revision,0) revision,coalesce(s.visits,0) visits,coalesce(s.readers,0) readers
from ab_report h left join ab_report_directory d on d.tenant_id=h.tenant_id and d.report_pid=h.pid and d.env_id=?
left join (select report_pid,sum(opens) visits,count(*) filter(where opens>0) readers from ab_report_personal where tenant_id=? and env_id=? group by report_pid) s on h.pid=s.report_pid
where h.tenant_id=? and not h.deleted_flag order by h.title,h.pid
""",
                        env(a),
                        a.tenantId(),
                        env(a),
                        a.tenantId()),
                "events",
                db.queryForList(
                        "select action,report_pid,folder,member_id::text actor,created_at from"
                            + " ab_report_directory_event where tenant_id=? and env_id=? order by"
                            + " created_at desc limit 100",
                        a.tenantId(),
                        env(a)));
    }

    @Transactional
    public boolean visit(Change c) {
        var a = actor();
        require(
                c.pid() != null
                        && ("OPEN".equals(c.action())
                                || "SHARE".equals(c.action())
                                || "FAVORITE".equals(c.action()) && c.favorite() != null),
                422,
                "PORTAL_ACTION");
        var catalog = publications.catalog(c.pid());
        require(catalog.size() == 1, 403, "PUBLICATION_UNAVAILABLE");
        require(
                !"SHARE".equals(c.action()) || catalog.getFirst().place().share(),
                403,
                "DIRECTORY_DENIED");
        if (!"SHARE".equals(c.action())) {
            boolean open = "OPEN".equals(c.action());
            db.update(
                    """
insert into ab_report_personal(tenant_id,env_id,member_id,report_pid,favorite,last_seen,opens)
values(?,?,?,?,?,case when ? then now() end,?)
on conflict(tenant_id,env_id,member_id,report_pid) do update set
favorite=case when excluded.opens=0 then excluded.favorite else ab_report_personal.favorite end,
last_seen=coalesce(excluded.last_seen,ab_report_personal.last_seen),opens=excluded.opens+ab_report_personal.opens
""",
                    a.tenantId(),
                    env(a),
                    a.memberId(),
                    c.pid(),
                    !open && c.favorite(),
                    open,
                    open ? 1 : 0);
        }
        audit(c, null);
        return true;
    }

    static boolean valid(String path) {
        return path != null
                && path.length() <= 250
                && path.split("/", -1).length <= 5
                && Arrays.stream(path.split("/", -1))
                        .allMatch(s -> s.equals(s.strip()) && s.matches("[\\p{L}\\p{N} _-]{1,50}"));
    }

    @Transactional
    public boolean configure(Change c) {
        var a = actor();
        String folder = c.folder();
        boolean move = "MOVE".equals(c.action());
        require(
                c.revision() != null
                        && c.revision() >= 0
                        && (move && "".equals(folder) || valid(folder)),
                422,
                "FOLDER");
        int updated;
        if (move) {
            require(
                    c.pid() != null
                            && Boolean.TRUE.equals(
                                    db.queryForObject(
                                            "select exists(select 1 from ab_report where"
                                                + " tenant_id=? and pid=? and not deleted_flag)",
                                            Boolean.class,
                                            a.tenantId(),
                                            c.pid())),
                    404,
                    "REPORT");
            updated =
                    c.revision() == 0
                            ? db.update(
                                    "insert into"
                                        + " ab_report_directory(tenant_id,env_id,report_pid,folder)"
                                        + " values(?,?,?,?) on conflict do nothing",
                                    a.tenantId(),
                                    env(a),
                                    c.pid(),
                                    folder)
                            : db.update(
                                    "update ab_report_directory set folder=?,revision=revision+1"
                                            + " where tenant_id=? and env_id=? and report_pid=? and"
                                            + " revision=?",
                                    folder,
                                    a.tenantId(),
                                    env(a),
                                    c.pid(),
                                    c.revision());
        } else {
            require(
                    "POLICY".equals(c.action())
                            && c.pid() == null
                            && c.kind() != null
                            && c.subject() != null
                            && c.subject().length() <= 2019
                            && c.print() != null
                            && c.share() != null
                            && c.export() != null
                            && c.entry() != null
                            && c.schedule() != null,
                    422,
                    "POLICY");
            var unique = ReportDirectory.validateSubjects(db, c.kind(), c.subject());
            String first = unique.iterator().next();
            String extra = String.join(",", unique.stream().skip(1).toList());
            updated =
                    c.revision() == 0
                            ? db.update(
                                    """
insert into ab_report_folder(tenant_id,env_id,folder,kind,subject,allow_export,allow_entry,allow_schedule,allow_print,allow_share,additional_subjects)
values(?,?,?,?,?,?,?,?,?,?,string_to_array(?,',')) on conflict do nothing
""",
                                    a.tenantId(),
                                    env(a),
                                    folder,
                                    c.kind(),
                                    first,
                                    c.export(),
                                    c.entry(),
                                    c.schedule(),
                                    c.print(),
                                    c.share(),
                                    extra)
                            : db.update(
                                    """
update ab_report_folder set kind=?,subject=?,allow_export=?,allow_entry=?,allow_schedule=?,allow_print=?,allow_share=?,additional_subjects=string_to_array(?,','),revision=revision+1
where tenant_id=? and env_id=? and folder=? and revision=?
""",
                                    c.kind(),
                                    first,
                                    c.export(),
                                    c.entry(),
                                    c.schedule(),
                                    c.print(),
                                    c.share(),
                                    extra,
                                    a.tenantId(),
                                    env(a),
                                    folder,
                                    c.revision());
        }
        require(updated == 1, 409, "DIRECTORY_REVISION");
        audit(c, folder);
        return true;
    }

    private void audit(Change c, String folder) {
        var a = actor();
        db.update(
                "insert into"
                    + " ab_report_directory_event(tenant_id,env_id,member_id,action,report_pid,folder,detail)"
                    + " values(?,?,?,?,?,?,?::jsonb)",
                a.tenantId(),
                env(a),
                a.memberId(),
                c.action(),
                c.pid(),
                folder,
                folder == null ? "{}" : security.encode(c));
    }
}

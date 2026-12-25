package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.REPORT_PUBLICATION_REVIEW;

import com.auraboot.framework.bi.report.runtime.ReportPublications.Change;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportReview {
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final ReportPublications releases;
    private final UserPermissionService permissions;

    public record Action(
            String action,
            int expected,
            Integer revision,
            Integer restore,
            String role,
            UUID id,
            String note) {}

    public record Delta(String path, String kind) {}

    static void compare(JsonNode before, JsonNode after, String path, List<Delta> out) {
        if (out.size() >= 201 || Objects.equals(before, after)) return;
        if (before != null && after != null && before.isObject() && after.isObject()) {
            var keys = new TreeSet<String>();
            before.fieldNames().forEachRemaining(keys::add);
            after.fieldNames().forEachRemaining(keys::add);
            for (var key : keys) {
                if (out.size() >= 201) break;
                compare(
                        before.get(key),
                        after.get(key),
                        path + "/" + key.replace("~", "~0").replace("/", "~1"),
                        out);
            }
        } else if (before != null && after != null && before.isArray() && after.isArray()) {
            for (int i = 0; i < Math.max(before.size(), after.size()) && out.size() < 201; i++)
                compare(before.get(i), after.get(i), path + "/" + i, out);
        } else
            out.add(new Delta(path, before == null ? "ADD" : after == null ? "REMOVE" : "CHANGE"));
    }

    public Map<String, Object> overview(String pid, Integer from, Integer to) {
        var a = actor();
        var draft =
                db.queryForList(
                        "select version,dsl::text body from ab_report where tenant_id=? and pid=?"
                                + " and not deleted_flag",
                        a.tenantId(),
                        pid);
        require(draft.size() == 1, 404, "REPORT");
        var before =
                db.queryForList(
                        "select dsl::text from ab_report_publication where tenant_id=? and env_id=?"
                                + " and report_pid=? and (?::int is null or generation=?) order by"
                                + " generation desc limit 1",
                        String.class,
                        a.tenantId(),
                        env(a),
                        pid,
                        from,
                        from);
        require(from == null || !before.isEmpty(), 404, "VERSION");
        var target =
                to == null
                        ? List.of((String) draft.getFirst().get("body"))
                        : db.queryForList(
                                "select dsl::text from ab_report_publication where tenant_id=? and"
                                        + " env_id=? and report_pid=? and generation=?",
                                String.class,
                                a.tenantId(),
                                env(a),
                                pid,
                                to);
        require(!target.isEmpty(), 404, "VERSION");
        var doc = security.parse(target.getFirst(), JsonNode.class);
        var changes = new ArrayList<Delta>();
        compare(
                security.parse(before.isEmpty() ? "{}" : before.getFirst(), JsonNode.class),
                doc,
                "",
                changes);
        var refs = new TreeSet<String>();
        for (var dataset : doc.path("datasets")) {
            var src = dataset.path("source");
            refs.add(
                    src.path("kind").asText()
                            + "/"
                            + src.path("code")
                                    .asText(
                                            src.path("queryCode")
                                                    .asText(
                                                            src.path("modelCode")
                                                                    .asText(
                                                                            src.path("pid")
                                                                                    .asText(
                                                                                            dataset.path(
                                                                                                            "id")
                                                                                                    .asText())))));
        }
        var rows =
                db.queryForList(
                        """
select r.id,r.expected,r.revision,r.restore,r.audience,r.state,r.note,r.decision,
r.created_at,r.closed_at,r.origin,coalesce(nullif(btrim(p.nick_name),''),p.user_name) author,
coalesce(nullif(btrim(d.nick_name),''),d.user_name) reviewer,r.proposer=? mine
from ab_report_review r
left join ab_user p on p.id=r.proposer and not p.deleted_flag
left join ab_user d on d.id=r.reviewer and not d.deleted_flag
where r.tenant_id=? and r.env_id=? and r.report_pid=? order by r.created_at desc limit 50
""",
                        a.userId(),
                        a.tenantId(),
                        env(a),
                        pid);
        return Map.of(
                "impact",
                ReportImpact.read(db, security, a.tenantId(), env(a), pid),
                "canReview",
                permissions.hasPermission(a.userId(), REPORT_PUBLICATION_REVIEW),
                "changes",
                changes.subList(0, Math.min(changes.size(), 200)),
                "truncated",
                changes.size() > 200,
                "sources",
                refs,
                "reviews",
                rows,
                "subscriptions",
                db.queryForObject(
                        "select count(*) from ab_report_subscription where tenant_id=? and env_id=?"
                                + " and report_pid=? and not paused",
                        Integer.class,
                        a.tenantId(),
                        env(a),
                        pid));
    }

    private void checkDependencies(ReportPublications.Candidate candidate) {
        var refs = security.references(security.parse(candidate.body(), JsonNode.class));
        var missing =
                db.queryForList(
                        """
with required as (select key kind,jsonb_array_elements_text(value) code from jsonb_each(?::jsonb))
select code from required r where
(kind='query' and not exists(select 1 from ab_named_query q where q.tenant_id=? and q.code=r.code and q.status='published'))
or (kind='model' and not exists(select 1 from ab_meta_model m where m.tenant_id=? and m.code=r.code and not m.deleted_flag and m.status='published'))
or (kind='semantic' and not exists(select 1 from ab_semantic_model s where s.tenant_id=? and s.code=r.code and not s.deleted_flag and upper(s.status) in ('PUBLISHED','ACTIVE')))
limit 1
""",
                        String.class,
                        security.encode(refs),
                        actor().tenantId(),
                        actor().tenantId(),
                        actor().tenantId());
        require(missing.isEmpty(), 409, "PROMOTION_DEPENDENCY");
    }

    @Transactional
    public UUID execute(String pid, Action action) {
        require(action.action() != null && action.expected() >= 0, 422, "ACTION");
        var a = actor();
        long tenant = a.tenantId(), environment = env(a);
        String note = Objects.toString(action.note(), "").strip();
        require(note.length() <= 300, 422, "REVIEW_NOTE");
        if ("PACKAGE".equals(action.action())) {
            UUID id = UUID.randomUUID();
            int issued =
                    db.update(
                            """
insert into ab_report_promotion(id,tenant_id,env_id,report_pid,generation,issuer)
select ?,tenant_id,env_id,report_pid,generation,? from ab_report_publication p
where tenant_id=? and env_id=? and report_pid=? and generation=? and action<>'WITHDRAW'
and not exists(select 1 from ab_report_publication n where n.tenant_id=p.tenant_id and n.env_id=p.env_id and n.report_pid=p.report_pid and n.generation>p.generation)
""",
                            id,
                            a.userId(),
                            tenant,
                            environment,
                            pid,
                            action.expected());
            require(issued == 1, 409, "NO_CURRENT_RELEASE");
            return id;
        }
        if ("REQUEST".equals(action.action())) {
            require(
                    !note.isBlank()
                            && action.role() != null
                            && action.role().length() <= 2048
                            && !(action.restore() != null && action.id() != null),
                    422,
                    "REVIEW_FIELDS");
            var change =
                    new Change(
                            action.expected(),
                            action.restore() == null ? "PUBLISH" : "ROLLBACK",
                            action.revision(),
                            action.restore(),
                            action.role());
            var candidate = releases.prepare(pid, change);
            if (action.id() != null) {
                checkDependencies(candidate);
                int accepted =
                        db.update(
                                """
update ab_report_promotion x set consumed_at=now(),destination=?
where x.id=? and x.tenant_id=? and x.env_id<>? and x.report_pid=? and x.consumed_at is null and x.created_at>now()-interval '24 hours'
and exists(select 1 from ab_report_publication p where p.tenant_id=x.tenant_id and p.env_id=x.env_id and p.report_pid=x.report_pid and p.generation=x.generation
and p.action<>'WITHDRAW' and p.dsl=?::jsonb and not exists(select 1 from ab_report_publication n where n.tenant_id=p.tenant_id and n.env_id=p.env_id and n.report_pid=p.report_pid and n.generation>p.generation))
""",
                                environment,
                                action.id(),
                                tenant,
                                environment,
                                pid,
                                candidate.body());
                require(accepted == 1, 409, "PROMOTION_INVALID");
            }
            UUID id = UUID.randomUUID();
            int inserted =
                    db.update(
                            """
insert into ab_report_review(id,tenant_id,env_id,report_pid,expected,revision,restore,audience,digest,source_stamp,proposer,state,note,origin)
values(?,?,?,?,?,?,?,?,?,?,?,'PENDING',?,?) on conflict do nothing
""",
                            id,
                            tenant,
                            environment,
                            pid,
                            action.expected(),
                            candidate.revision(),
                            action.restore(),
                            action.restore() == null ? action.role() : "",
                            candidate.fingerprint(),
                            candidate.stamp(),
                            a.userId(),
                            note,
                            action.id());
            require(inserted == 1, 409, "REVIEW_PENDING");
            return id;
        }
        require(
                action.id() != null
                        && Set.of("CANCEL", "REJECT", "APPROVE").contains(action.action()),
                422,
                "REVIEW_ACTION");
        var rows =
                db.queryForList(
                        "select * from ab_report_review where tenant_id=? and env_id=? and"
                                + " report_pid=? and id=? and state='PENDING' for update",
                        tenant,
                        environment,
                        pid,
                        action.id());
        require(rows.size() == 1, 409, "REVIEW_CLOSED");
        var row = rows.getFirst();
        boolean mine = a.userId().equals(row.get("proposer"));
        require(mine == "CANCEL".equals(action.action()), 403, "REVIEW_SEPARATION");
        if (!mine) {
            require(
                    permissions.hasPermission(a.userId(), REPORT_PUBLICATION_REVIEW),
                    403,
                    "REVIEW_PERMISSION");
        }
        String state =
                switch (action.action()) {
                    case "CANCEL" -> "CANCELLED";
                    case "REJECT" -> {
                        require(!note.isBlank(), 422, "REVIEW_NOTE");
                        yield "REJECTED";
                    }
                    default -> {
                        Integer restore = (Integer) row.get("restore");
                        var change =
                                new Change(
                                        (int) row.get("expected"),
                                        restore == null ? "PUBLISH" : "ROLLBACK",
                                        (int) row.get("revision"),
                                        restore,
                                        (String) row.get("audience"));
                        var candidate = releases.prepare(pid, change);
                        require(
                                candidate.fingerprint().equals(row.get("digest"))
                                        && candidate.stamp().equals(row.get("source_stamp")),
                                409,
                                "REVIEW_CHANGED");
                        if (row.get("origin") != null) {
                            checkDependencies(candidate);
                            require(
                                    Boolean.TRUE.equals(
                                            db.queryForObject(
                                                    """
select exists(select 1 from ab_report_promotion x join ab_report_publication p on p.tenant_id=x.tenant_id and p.env_id=x.env_id and p.report_pid=x.report_pid and p.generation=x.generation
where x.id=? and x.tenant_id=? and x.destination=? and x.report_pid=? and p.action<>'WITHDRAW'
and not exists(select 1 from ab_report_publication n where n.tenant_id=p.tenant_id and n.env_id=p.env_id and n.report_pid=p.report_pid and n.generation>p.generation))
""",
                                                    Boolean.class,
                                                    row.get("origin"),
                                                    tenant,
                                                    environment,
                                                    pid)),
                                    409,
                                    "PROMOTION_STALE");
                        }
                        releases.apply(pid, change, candidate);
                        yield "APPROVED";
                    }
                };
        db.update(
                "update ab_report_review set state=?,reviewer=?,decision=?,closed_at=now() where"
                        + " id=?",
                state,
                a.userId(),
                note,
                action.id());
        return action.id();
    }
}

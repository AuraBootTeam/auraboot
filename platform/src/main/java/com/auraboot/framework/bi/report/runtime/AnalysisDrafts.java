package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.bi.report.dataset.*;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.util.*;

@Service
@RequiredArgsConstructor
public class AnalysisDrafts {
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final UserPermissionService permissions;
    private final DatasetEngine engine;

    // Payloads contain only the restricted exploration and presentation choices.
    public record Proposal(
            JsonNode source,
            String mode,
            String view,
            String sort,
            String rank,
            int top,
            List<String> rows,
            List<String> columns,
            ReaderIntent intent,
            List<String> levels) {
        Proposal withIntent(ReaderIntent target) {
            return new Proposal(source, mode, view, sort, rank, top, rows, columns, target, levels);
        }
    }

    public record ReaderIntent(String role, String name, String pid) {}

    public record ReaderChoice(String value, String label) {}

    // Only expose report-capable roles, never membership or the organization directory.
    public List<ReaderChoice> readers(String query, int page) {
        authorize(false);
        require(page >= 0 && page < 1000 && query.length() <= 128, 422, "DRAFT_READER");
        return db.query(
                """
                select r.code, r.name from ab_role r
                where r.tenant_id=? and not r.deleted_flag and r.status='active' and not r.is_system
                  and r.code<>'*' and not starts_with(r.code,'@') and strpos(r.code,',')=0
                  and strpos(lower(r.name || ' ' || r.code), lower(?))>0
                  and exists (
                    select 1 from ab_role_permission g join ab_permission p on p.id=g.permission_id
                    where g.tenant_id=r.tenant_id and g.role_id=r.id and not g.deleted_flag
                      and g.status='active' and g.grant_type='grant'
                      and (g.effective_date is null or g.effective_date<=now())
                      and (g.expiry_date is null or g.expiry_date>now())
                      and p.code=? and p.status='active' and not p.deleted_flag)
                order by r.name,r.code,r.id limit 21 offset ?
                """,
                (r, n) -> new ReaderChoice(r.getString(1), r.getString(2)),
                actor().tenantId(), query.strip(), REPORT_DEFINITION_VIEW, page * 20);
    }

    private ReaderIntent resolve(String target) {
        if (target == null) return null;
        target = target.strip();
        require(validTarget(target), 422, "DRAFT_READER");
        var rows = db.query("""
                select code,name,pid from ab_role where tenant_id=? and not deleted_flag
                and status='active' and (name=? or code=?) limit 2
                """, (r,n) -> new ReaderIntent(r.getString(1),r.getString(2),r.getString(3)),
                actor().tenantId(), target, target);
        require(rows.size()==1 && validTarget(rows.getFirst().role()), 422, "DRAFT_READER");
        return rows.getFirst();
    }

    static boolean validTarget(String target) {
        return target != null && !target.isBlank() && target.length() <= 128
                && !target.equals("*") && !target.startsWith("@") && !target.contains(",");
    }

    static ReaderIntent accepted(JdbcTemplate db, RunSecurity security, String pid) {
        var a = actor();
        var found = db.query("""
                select id,owner_id,revision,payload from ab_report_analysis_draft
                where tenant_id=? and env_id=? and report_pid=? and status='ACCEPTED'
                """, (r,n) -> security.parse(security.open(a.tenantId(),r.getObject(1,UUID.class),
                "draft/" + env(a) + "/" + r.getLong(2) + "/" + r.getInt(3), r.getString(4)),
                Proposal.class), a.tenantId(),env(a),pid);
        require(found.size() <= 1,409,"DRAFT_AMBIGUOUS");
        return found.isEmpty() ? null : found.getFirst().intent();
    }

    public Map<String,ReaderIntent> intent(String pid) {
        authorize(true);
        var target = accepted(db,security,pid);
        return target == null ? Map.of() : Map.of("reader",target);
    }

    public record Change(UUID id, int revision, String action, Proposal proposal, String reader) {}

    public record Item(
            UUID id,
            int revision,
            String status,
            String title,
            String mode,
            String reportPid,
            String requester, ReaderIntent intent) {}

    public record Open(Item item, Proposal proposal) {}

    private record Stored(
            UUID id,
            int revision,
            String status,
            long owner,
            String payload,
            String pid,
            String requester) {}

    private void authorize(boolean reviewing) {
        var a = actor();
        require(
                reviewing
                        ? security.mayInspectDefinition()
                        : permissions.hasPermission(a.userId(), REPORT_ANALYSIS_EXPLORE)
                                && permissions.hasPermission(a.userId(), REPORT_ANALYSIS_DRAFT),
                403,
                "DRAFT_PERMISSION");
    }

    private Proposal decode(Stored s) {
        return security.parse(
                security.open(
                        actor().tenantId(),
                        s.id(),
                        "draft/" + env(actor()) + "/" + s.owner() + "/" + s.revision(),
                        s.payload()),
                Proposal.class);
    }

    private Item item(Stored s, Proposal p) {
        return new Item(
                s.id(),
                s.revision(),
                s.status(),
                p.source().path("title").asText(),
                p.mode(),
                s.pid(),
                s.requester(), p.intent());
    }

    private List<Stored> select(boolean reviewing, UUID id, int offset) {
        authorize(reviewing);
        var a = actor();
        return db.query(
                """
           select id,revision,status,owner_id,payload,report_pid,
           (select coalesce(nullif(u.nick_name,''),u.user_name) from ab_tenant_member m join ab_user u on u.id=m.user_id
            where m.tenant_id=d.tenant_id and m.id=d.owner_id and not m.deleted_flag and m.status='active' and not u.deleted_flag)
           from ab_report_analysis_draft d
           where tenant_id=? and env_id=? and
           ((? and status='PENDING' and owner_id<>?) or (not ? and owner_id=?))
           and (?::uuid is null or id=?) order by updated_at desc,id limit 20 offset ?
           """,
                (r, n) ->
                        new Stored(
                                r.getObject(1, UUID.class),
                                r.getInt(2),
                                r.getString(3),
                                r.getLong(4),
                                r.getString(5),
                                r.getString(6),
                                r.getString(7)),
                a.tenantId(),
                env(a),
                reviewing,
                a.memberId(),
                reviewing,
                a.memberId(),
                id,
                id,
                offset);
    }

    public List<Item> list(boolean reviewing, int offset) {
        require(offset >= 0 && offset <= 100000, 422, "OFFSET");
        return select(reviewing, null, offset).stream().map(s -> item(s, decode(s))).toList();
    }

    private Stored get(boolean reviewing, UUID id, int revision) {
        require(id != null, 422, "DRAFT_ID");
        var found = select(reviewing, id, 0);
        require(found.size() == 1, 404, "DRAFT_UNAVAILABLE");
        var s = found.getFirst();
        require(s.revision() == revision, 409, "DRAFT_STALE");
        return s;
    }

    static void validate(Proposal p) {
        require(
                p != null
                        && p.source() != null
                        && p.source().path("title").isTextual()
                        && !p.source().path("title").asText().isBlank()
                        && p.source().path("title").asText().length() <= 128
                        && List.of("block", "grid").contains(Objects.toString(p.mode(), ""))
                        && List.of("table", "line", "bar").contains(Objects.toString(p.view(), ""))
                        && AnalysisOrder.valid(p.sort(), p.top())
                        && p.rows() != null
                        && p.columns() != null,
                422,
                "DRAFT_INPUT");
        BlockFacts.requireExploration(p.source());
        var dimensions = new ArrayList<>(p.rows());
        dimensions.addAll(p.columns());
        if (p.levels() != null) {
            var fields = new HashSet<String>();
            p.source().at("/datasets/0/fields").forEach(f -> fields.add(f.path("id").asText()));
            require(
                    p.levels().size() <= 10
                            && new HashSet<>(p.levels()).size() == p.levels().size()
                            && fields.containsAll(p.levels())
                            && Collections.disjoint(dimensions, p.levels()),
                    422,
                    "DRAFT_LEVELS");
        }
        require(
                !dimensions.isEmpty()
                        && dimensions.equals(
                                BlockFacts.previewAxes(p.source().at("/layout/blocks/0")))
                        && p.source().path("parameters").isEmpty(),
                422,
                "DRAFT_AXES");
        require(AnalysisOrder.matches(p.source(), dimensions, p.sort(), p.top(), p.rank()),
                422, "DRAFT_RANK");
    }

    private void verify(Proposal p) {
        validate(p);
        // Re-resolve the pinned release, model and fields for this actor on every read and submit.
        engine.blocks(new DatasetEngine.Trial("Explore", p.source(), Map.of(), null, null));
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 35)
    public Open open(boolean reviewing, UUID id, int revision) {
        var s = get(reviewing, id, revision);
        if (reviewing) {
            var tenant = actor().tenantId();
            Long user =
                    db.queryForObject(
                            "select max(m.user_id) from ab_tenant_member m join ab_user u on"
                                + " u.id=m.user_id where m.tenant_id=? and m.id=? and not"
                                + " m.deleted_flag and m.status='active' and not u.deleted_flag",
                            Long.class,
                            tenant,
                            s.owner());
            require(
                    user != null
                            && permissions.hasPermission(
                                    tenant, user, s.owner(), REPORT_ANALYSIS_DRAFT)
                            && permissions.hasPermission(
                                    tenant, user, s.owner(), REPORT_ANALYSIS_EXPLORE),
                    403,
                    "REQUESTER_PERMISSION");
        }
        var p = decode(s);
        verify(p);
        return new Open(item(s, p), p);
    }

    static String next(String status, String action) {
        if ("SAVE".equals(action) && ("PRIVATE".equals(status) || "RETURNED".equals(status)))
            return "PRIVATE";
        if ("SUBMIT".equals(action) && "PRIVATE".equals(status)) return "PENDING";
        if ("WITHDRAW".equals(action) && "PENDING".equals(status)) return "PRIVATE";
        if ("RETURN".equals(action) && "PENDING".equals(status)) return "RETURNED";
        if ("ACCEPT".equals(action) && "PENDING".equals(status)) return "ACCEPTED";
        throw new Problem(409, "DRAFT_STATE");
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 35)
    public Item change(Change c, boolean reviewing) {
        authorize(reviewing);
        require(
                reviewing
                        ? "RETURN".equals(c.action())
                        : Set.of("SAVE", "SUBMIT", "WITHDRAW")
                                .contains(Objects.toString(c.action(), "")),
                403,
                "DRAFT_ACTION");
        var a = actor();
        if (c.id() == null) {
            require(
                    !reviewing && "SAVE".equals(c.action()) && c.revision() == 0,
                    422,
                    "DRAFT_CREATE");
            var id = UUID.randomUUID();
            require(c.proposal() != null && c.proposal().intent() == null,422,"DRAFT_INPUT");
            var body = seal(id, a.memberId(), 1, c.proposal());
            verify(c.proposal());
            db.update(
                    "insert into"
                        + " ab_report_analysis_draft(tenant_id,env_id,id,owner_id,revision,status,payload)"
                        + " values(?,?,?,?,1,'PRIVATE',?)",
                    a.tenantId(),
                    env(a),
                    id,
                    a.memberId(),
                    body);
            return item(new Stored(id, 1, "PRIVATE", a.memberId(), body, null, null), c.proposal());
        }
        var s = get(reviewing, c.id(), c.revision());
        if ("SAVE".equals(c.action()))
            require(c.proposal() != null && c.proposal().intent()==null,422,"DRAFT_INPUT");
        var p = "SAVE".equals(c.action()) ? c.proposal() : decode(s);
        if ("SUBMIT".equals(c.action())) p = p.withIntent(resolve(c.reader()));
        if ("SAVE".equals(c.action()) || "SUBMIT".equals(c.action())) verify(p);
        return advance(s, p, c.action(), reviewing, null);
    }

    private String seal(UUID id, long owner, int revision, Proposal p) {
        var a = actor();
        String text = security.encode(p);
        require(text.length() <= 262144, 413, "DRAFT_SIZE");
        return security.protect(
                a.tenantId(), id, "draft/" + env(a) + "/" + owner + "/" + revision, text);
    }

    private Item advance(Stored s, Proposal p, String action, boolean reviewing, String pid) {
        var a = actor();
        var state = next(s.status(), action);
        var body = seal(s.id(), s.owner(), s.revision() + 1, p);
        require(
                db.update(
                                """
        update ab_report_analysis_draft set status=?,revision=revision+1,payload=?,reviewer_id=?,report_pid=?,updated_at=now()
        where tenant_id=? and env_id=? and id=? and revision=? and status=? and owner_id=?
        """,
                                state,
                                body,
                                reviewing ? a.memberId() : null,
                                pid,
                                a.tenantId(),
                                env(a),
                                s.id(),
                                s.revision(),
                                s.status(),
                                s.owner())
                        == 1,
                409,
                "DRAFT_STALE");
        return item(
                new Stored(s.id(), s.revision() + 1, state, s.owner(), body, pid, s.requester()),
                p);
    }

    void accept(UUID id, int revision, String pid) {
        var s = get(true, id, revision);
        var p = decode(s);
        if (p.intent() != null)
            require(p.intent().equals(resolve(p.intent().role())), 409, "DRAFT_READER");
        advance(s, p, "ACCEPT", true, pid);
    }
}

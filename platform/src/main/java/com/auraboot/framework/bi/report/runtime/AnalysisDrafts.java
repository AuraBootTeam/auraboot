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
            List<String> columns) {}

    public record Change(UUID id, int revision, String action, Proposal proposal) {}

    public record Item(
            UUID id,
            int revision,
            String status,
            String title,
            String mode,
            String reportPid,
            String requester) {}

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
                s.requester());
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
                        && List.of("source", "asc", "desc").contains(Objects.toString(p.sort(), ""))
                        && p.top() >= 0
                        && p.top() <= 10000
                        && p.rows() != null
                        && p.columns() != null,
                422,
                "DRAFT_INPUT");
        BlockFacts.requireExploration(p.source());
        var dimensions = new ArrayList<>(p.rows());
        dimensions.addAll(p.columns());
        require(
                !dimensions.isEmpty()
                        && dimensions.equals(
                                BlockFacts.previewAxes(p.source().at("/layout/blocks/0")))
                        && p.source().path("parameters").isEmpty(),
                422,
                "DRAFT_AXES");
        var order = p.source().path("analysisOrder");
        boolean ranked = p.top() != 0 || !"source".equals(p.sort());
        require(
                ranked == p.source().has("analysisOrder")
                        && (!ranked
                                || (order.path("top").asInt() == p.top()
                                        && order.path("direction")
                                                .asText()
                                                .equals("asc".equals(p.sort()) ? "asc" : "desc")
                                        && order.path("measure").asText().equals(p.rank()))),
                422,
                "DRAFT_RANK");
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
        var p = "SAVE".equals(c.action()) ? c.proposal() : decode(s);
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
        advance(s, decode(s), "ACCEPT", true, pid);
    }
}

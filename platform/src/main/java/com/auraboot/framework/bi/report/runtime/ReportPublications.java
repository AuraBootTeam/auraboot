package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.compiler.ReportCompilation;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportPublications {
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final ReportStorageService reports;

    @Schema(name = "ReportPublicationsChange")
    public record Change(
            int expected, String action, Integer revision, Integer restore, String role) {}

    @Schema(name = "ReportPublicationsEntry")
    public record Entry(
            String pid,
            int generation,
            String action,
            int revision,
            Integer restoredFrom,
            String title,
            String role,
            String digest,
            String author,
            Instant created) {}

    public record Reader(
            String pid,
            int generation,
            int revision,
            String title,
            JsonNode parameters,
            JsonNode panel,
            boolean fill,
            boolean analysis,
            ReportDirectory.Place place,
            String sourceTrust,
            Instant dataAsOf,
            Instant publishedAt,
            boolean monthQuery) {}

    private static final String HISTORY =
            """
            select p.*,case when starts_with(p.audience::text,'@')
                          then p.audience::text else r.code end audience_code from ab_report_publication p
            left join ab_role r on r.tenant_id=p.tenant_id and r.id::text=p.audience::text
            where p.tenant_id=? and p.env_id=? and p.report_pid=? order by p.generation desc
            """;

    public List<Entry> history(String pid) {
        var a = actor();
        return db.query(
                HISTORY,
                (r, n) ->
                        new Entry(
                                pid,
                                r.getInt("generation"),
                                r.getString("action"),
                                r.getInt("revision"),
                                (Integer) r.getObject("restored_from"),
                                r.getString("title"),
                                r.getObject("audience") == null
                                        ? "*"
                                        : Objects.toString(r.getString("audience_code"), ""),
                                r.getString("digest"),
                                r.getString("actor_id"),
                                r.getTimestamp("created_at").toInstant()),
                a.tenantId(),
                env(a),
                pid);
    }

    public record RouteField(
            String id, String label, String kind, boolean multiple, boolean required) {}

    public record Embed(String binding, List<RouteField> fields) {}

    public Embed embed(String pid) {
        require(pid != null && !pid.isBlank(), 400, "PID_REQUIRED");
        var visible = catalog(pid);
        require(visible.size() == 1, 403, "NOT_AVAILABLE");
        var reader = visible.getFirst();
        var cmd = new Command(pid, reader.revision(), Map.of(), null, reader.generation());
        var scope = security.scope(cmd, false, false);
        var doc = security.parse((String) resolve(db, cmd, true).get("body"), JsonNode.class);
        var fields = new ArrayList<RouteField>();
        for (var p : doc.path("parameters")) {
            if ("route".equals(p.path("input").asText()) && !p.path("readOnly").asBoolean()) {
                fields.add(
                        new RouteField(
                                p.path("id").asText(),
                                p.path("label").asText(""),
                                p.path("kind").asText(),
                                p.path("multiple").asBoolean(),
                                p.path("required").asBoolean()
                                        && !p.has("default")
                                        && !p.has("period")));
            }
        }
        return new Embed(hash(scope + "/" + reader.generation()), fields);
    }

    public List<Reader> catalog(String pid) {
        var places = ReportDirectory.load(db, pid);
        var identities = new HashMap<String, Set<String>>();
        var a = actor();
        return db
                .query(
                        """
select p.report_pid,p.generation,p.revision,p.title,case when ?::text is null then '[]'::jsonb else
 coalesce((select jsonb_agg(v) from jsonb_array_elements(p.dsl->'parameters') v where v->>'input'='user'),'[]'::jsonb) end params,case when ?::text is not null then p.dsl->'panel' end panel, jsonb_exists(p.dsl,'fill'), jsonb_exists(p.dsl,'readerView'),p.audience::text,
case when trust.total=0 then 'DIRECT'
     when trust.marked<trust.total then 'UNVERIFIED'
     when trust.valid_until<=current_timestamp then 'STALE' else 'CURRENT' end,
case when trust.total=trust.marked then trust.watermark end,p.created_at,
not jsonb_exists(p.dsl,'panel') and not jsonb_exists(p.dsl,'readerView')
and not jsonb_exists(p.dsl,'fill') and
(select count(*)>0 from jsonb_array_elements(p.dsl->'parameters') param
 where param->>'input'='user' and param->>'kind'='dateRange' and not coalesce((param->>'readOnly')::boolean,false))
from ab_report h join lateral (
select * from ab_report_publication where tenant_id=h.tenant_id and report_pid=h.pid and env_id=?
order by generation desc limit 1) p on true
left join lateral (
 select count(*) total,count(c.data_as_of) marked,min(c.data_as_of) watermark,
 min(c.data_as_of+c.freshness_hours*interval '1 hour') valid_until
 from jsonb_path_query(p.dsl,'$.**.datasets[*].source') src
 left join lateral (
   select revision,action from ab_report_dataset_revision d where d.tenant_id=p.tenant_id
   and d.env_id=p.env_id and d.code=src->>'code' and d.action<>'DRAFT' order by revision desc limit 1
 ) live on src->>'kind'='shared' and live.action<>'WITHDRAW' and live.revision::text=src->>'version'
 left join lateral (
   select certified,data_as_of,freshness_hours from ab_report_dataset_certification x
   where x.tenant_id=p.tenant_id and x.env_id=p.env_id and x.code=src->>'code'
   and x.revision=live.revision order by decision desc limit 1
 ) c on c.certified
) trust on true
where h.tenant_id=? and not h.deleted_flag and h.status in ('draft','active','published')
and (?::text is null or h.pid=?) and p.action<>'WITHDRAW' and
"""
                                + AUDIENCE
                                + " order by p.title,p.report_pid",
                        (r, n) -> !matches(db, r.getString(9), a.memberId(), identities)
                                ? null : new Reader(
                                        r.getString(1),
                                        r.getInt(2),
                                        r.getInt(3),
                                        r.getString(4),
                                        security.parse(
                                                Objects.toString(r.getString(5), "[]"),
                                                JsonNode.class),
                                        r.getString(6) == null
                                                ? null
                                                : security.parse(r.getString(6), JsonNode.class),
                                        r.getBoolean(7),
                                        r.getBoolean(8),
                                        places.getOrDefault(r.getString(1), ReportDirectory.ROOT)
                                                .place(),
                                        r.getString(10),
                                        r.getTimestamp(11) == null ? null : r.getTimestamp(11).toInstant(),
                                        r.getTimestamp(12).toInstant(),
                                        r.getBoolean(13)),
                        pid,
                        pid,
                        env(a),
                        a.tenantId(),
                        pid,
                        pid,
                        a.memberId())
                .stream()
                .filter(Objects::nonNull)
                .filter(r -> places.getOrDefault(r.pid(), ReportDirectory.ROOT).visible())
                .toList();
    }

    private String audience(String selection) {
        require(selection != null && !selection.isBlank() && selection.length() <= 2048, 422, "AUDIENCE");
        if ("*".equals(selection)) return null;
        if (selection.startsWith("@")) {
            var parts = selection.substring(1).split(":", 2);
            require(parts.length == 2 && Set.of("user", "department", "department_tree").contains(parts[0]),
                    422, "AUDIENCE");
            var ids = ReportDirectory.validateSubjects(db, parts[0], parts[1]);
            return "@" + parts[0] + ":" + String.join(",", new TreeSet<>(ids));
        }
        var ids = db.queryForList("select id from ab_role where tenant_id=? and code=?"
                + " and status='active' and not deleted_flag", Long.class, actor().tenantId(), selection);
        require(ids.size() == 1, 422, "AUDIENCE");
        return ids.getFirst().toString();
    }

    // SQL checks legacy numeric role IDs. Directory identities are fetched once per kind and request.
    static boolean matches(JdbcTemplate db, String scope, long member, Map<String, Set<String>> cache) {
        if (scope == null || !scope.startsWith("@")) return true;
        var parts = scope.substring(1).split(":", 2);
        if (parts.length != 2 || !Set.of("user", "department", "department_tree").contains(parts[0]))
            return false;
        var identities = cache.computeIfAbsent(parts[0], kind -> ReportDirectory.subjects(db, kind, member));
        return Arrays.stream(parts[1].split(",")).anyMatch(identities::contains);
    }

    public record ReaderCheck(String user, String role, int revision) {}
    public record ReaderDecision(boolean audience, boolean folder, boolean view, boolean export) {}

    /** Check the candidate distribution policy without assuming another user's identity. */
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ReaderDecision simulate(String pid, ReaderCheck request) {
        var tenant = actor().tenantId();
        var targets = db.queryForList("""
                select m.id,m.user_id from ab_tenant_member m join ab_user u on u.id=m.user_id
                where m.tenant_id=? and u.pid=? and not m.deleted_flag and not u.deleted_flag
                and m.status='active'
                """, tenant, request.user());
        require(targets.size() == 1, 422, "READER");
        require(Boolean.TRUE.equals(db.queryForObject("select exists(select 1 from ab_report"
                + " where tenant_id=? and pid=? and version=? and not deleted_flag)",
                Boolean.class, tenant, pid, request.revision())), 412, "STALE_DRAFT");
        long member = (long) targets.getFirst().get("id");
        long user = (long) targets.getFirst().get("user_id");
        var scope = audience(request.role());
        boolean included = scope == null || (scope.startsWith("@")
                ? matches(db, scope, member, new HashMap<>())
                : ReportDirectory.subjects(db, "role", member).contains(request.role()));
        var directory = ReportDirectory.load(db, pid, member).getOrDefault(pid, ReportDirectory.ROOT);
        boolean view = included && directory.visible() && security.readerPermission(user, member, false);
        return new ReaderDecision(included, directory.visible(), view,
                view && directory.place().export() && security.readerPermission(user, member, true));
    }

    private static final String AUDIENCE =
            """
(p.audience is null or starts_with(p.audience::text,'@') or exists (
select 1 from ab_user_role u join ab_role r on r.id=u.role_id and r.tenant_id=u.tenant_id
where u.tenant_id=p.tenant_id and u.member_id=? and u.role_id::text=p.audience::text
and not u.deleted_flag and not r.deleted_flag and r.status='active' and u.status='active'
and (u.effective_date is null or u.effective_date<=current_date)
and (u.expiry_date is null or u.expiry_date>=current_date)))
""";

    static Map<String, Object> resolve(JdbcTemplate db, Command cmd, boolean current) {
        var a = actor();
        var rows =
                db.queryForList(
                        """
select p.dsl::text as body,p.source_stamp,p.audience::text as audience from ab_report_publication p
join lateral (select * from ab_report_publication where tenant_id=p.tenant_id and env_id=p.env_id and report_pid=p.report_pid order by generation desc limit 1) live on true
where p.tenant_id=? and p.env_id=? and p.report_pid=? and p.generation=? and p.revision=?
and p.action<>'WITHDRAW' and live.action<>'WITHDRAW' and (not ? or live.generation=p.generation)
and not exists(select 1 from ab_report_publication x where x.tenant_id=p.tenant_id and x.env_id=p.env_id
and x.report_pid=p.report_pid and x.generation>p.generation and (x.action='WITHDRAW' or x.audience is distinct from p.audience))
and
"""
                                + AUDIENCE,
                        a.tenantId(),
                        env(a),
                        cmd.pid(),
                        cmd.publication(),
                        cmd.revision(),
                        current,
                        a.memberId());
        require(rows.size() == 1 && matches(db, (String) rows.getFirst().get("audience"),
                        a.memberId(), new HashMap<>()), 403, "PUBLICATION_UNAVAILABLE");
        var access =
                ReportDirectory.load(db, cmd.pid()).getOrDefault(cmd.pid(), ReportDirectory.ROOT);
        require(access.visible(), 403, "PUBLICATION_UNAVAILABLE");
        var result = rows.getFirst();
        result.put("directory", access);
        return result;
    }

    @Transactional
    public Entry change(String pid, Change change) {
        var candidate = prepare(pid, change);
        require("WITHDRAW".equals(change.action()) || !managed(pid), 409, "REVIEW_REQUIRED");
        return apply(pid, change, candidate);
    }

    boolean managed(String pid) {
        var a = actor();
        return Boolean.TRUE.equals(
                db.queryForObject(
                        "select exists(select 1 from ab_report_review where tenant_id=? and"
                                + " env_id=? and report_pid=?)",
                        Boolean.class,
                        a.tenantId(),
                        env(a),
                        pid));
    }

    record Candidate(
            int revision, String audience, String body, String title, String digest, String stamp) {
        String fingerprint() {
            return hash(digest + "/" + audience + "/" + body);
        }
    }

    Candidate prepare(String pid, Change change) {
        var a = actor();
        long tenant = a.tenantId(), environment = env(a);
        require(
                change.action() != null
                        && Set.of("PUBLISH", "ROLLBACK", "WITHDRAW").contains(change.action()),
                422,
                "ACTION");
        var draft =
                db.queryForList(
                        "select code,version,dsl::text body from ab_report where tenant_id=? and"
                                + " pid=? and not deleted_flag and status in"
                                + " ('draft','active','published') for update",
                        tenant,
                        pid);
        require(draft.size() == 1, 404, "REPORT_UNAVAILABLE");
        var current = db.queryForList(HISTORY + " limit 1", tenant, environment, pid);
        int head = current.isEmpty() ? 0 : (int) current.getFirst().get("generation");
        require(head == change.expected(), 412, "STALE_PUBLICATION");
        boolean publish = "PUBLISH".equals(change.action()),
                rollback = "ROLLBACK".equals(change.action());
        require(
                publish || (head > 0 && !"WITHDRAW".equals(current.getFirst().get("action"))),
                409,
                "NO_LIVE_PUBLICATION");
        String audience = null;
        Map<String, Object> item;
        if (publish) {
            require(
                    Objects.equals(change.revision(), draft.getFirst().get("version")),
                    412,
                    "STALE_DRAFT");
            audience = audience(change.role());
            item = draft.getFirst();
        } else {
            audience = Objects.toString(current.getFirst().get("audience"), null);
            var old =
                    db.queryForList(
                            "select revision as version,dsl::text body,source_stamp,digest from"
                                    + " ab_report_publication where tenant_id=? and env_id=? and"
                                    + " report_pid=? and generation=? and action<>'WITHDRAW'",
                            tenant,
                            environment,
                            pid,
                            rollback ? change.restore() : Integer.valueOf(head));
            require(old.size() == 1 && (!rollback || change.restore() < head), 422, "RESTORE");
            item = old.getFirst();
        }
        int revision = (int) item.get("version");
        String body = (String) item.get("body");
        JsonNode doc = security.parse(body, JsonNode.class);
        String digest = (String) item.get("digest"), stamp = (String) item.get("source_stamp");
        if (publish || rollback) {
            require(
                    "2.1.0".equals(doc.path("version").asText())
                            && Set.of("block", "cellGrid")
                                    .contains(doc.at("/layout/kind").asText()),
                    422,
                    "UNSUPPORTED_LAYOUT");
            var bound =
                    ReportCompilation.preview(
                            (String) draft.getFirst().get("code"),
                            doc,
                            ref -> reports.findByCode(tenant, ref));
            require(bound.diagnostic() == null, 422, "INVALID_BINDING");
            ReaderProjection.validate(doc);
            ReleaseQuality.check(doc);
            var fresh = security.sourceStamp(tenant, security.references(doc));
            require(
                    !rollback || (fresh.equals(stamp) && bound.digest().equals(digest)),
                    409,
                    "DEPENDENCY_CHANGED");
            digest = bound.digest();
            stamp = fresh;
        }
        return new Candidate(revision, audience, body, doc.path("title").asText(), digest, stamp);
    }

    Entry apply(String pid, Change change, Candidate c) {
        var a = actor();
        db.update(
                """
insert into ab_report_publication(tenant_id,env_id,report_pid,generation,action,revision,restored_from,actor_id,title,audience,dsl,digest,source_stamp)
values(?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?)
""",
                a.tenantId(),
                env(a),
                pid,
                change.expected() + 1,
                change.action(),
                c.revision(),
                "ROLLBACK".equals(change.action()) ? change.restore() : null,
                a.userId(),
                c.title(),
                c.audience(),
                c.body(),
                c.digest(),
                c.stamp());
        return history(pid).getFirst();
    }
}

package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.compiler.ReportCompilation;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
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
    @org.springframework.beans.factory.annotation.Autowired
    @org.springframework.context.annotation.Lazy
    private DatasetEngine datasets;
    @org.springframework.beans.factory.annotation.Autowired
    private WorkbookArchive archives;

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
        return catalog(pid, ReportDirectory.load(db, pid), null);
    }

    // Reuse the exact publication audience, directory and source checks for a bounded PID batch.
    Map<String, Reader> visibleBatch(List<String> ids, Map<String, ReportDirectory.Access> places) {
        var visible = new HashMap<String, Reader>();
        if (!ids.isEmpty())
            catalog(null, places, String.join(",", ids)).forEach(r -> visible.put(r.pid(), r));
        return visible;
    }

    String catalogVersion(boolean personal) {
        var a = actor();
        return db.queryForObject(
                """
            select concat_ws('/',
              (select count(*) from ab_report_publication where tenant_id=? and env_id=?),
              (select count(*) from ab_report_directory_event where tenant_id=? and env_id=? and action in ('MOVE','POLICY','STEWARD')),
              (select coalesce(sum(hashtext(report_pid||favorite::text||case when ? then coalesce(last_seen::text,'') else '' end)),0)
               from ab_report_personal where tenant_id=? and env_id=? and member_id=? and (favorite or ?)))
            """,
                String.class,
                a.tenantId(),
                env(a),
                a.tenantId(),
                env(a),
                personal,
                a.tenantId(),
                env(a),
                a.memberId(),
                personal);
    }

    public record LibraryItem(Reader report, boolean favorite, Instant seen) {}

    public record LibraryPage(List<LibraryItem> items, String next) {}

    private record Position(int rank, long activity, String title, String pid, String stamp) {}

    private record LibraryCandidate(Position position, boolean favorite, Instant seen) {}

    private Position position(String cursor, String stamp) {
        if (cursor.isEmpty()) return new Position(-1, 0, "", "", stamp);
        try {
            var key =
                    security.parse(
                            new String(
                                    Base64.getUrlDecoder().decode(cursor),
                                    java.nio.charset.StandardCharsets.UTF_8),
                            Position.class);
            if (key.pid() != null && key.title() != null) {
                if (!stamp.equals(key.stamp())) throw new Problem(409, "CATALOG_CHANGED");
                return key;
            }
        } catch (Problem e) {
            if (e.status == 409) throw e;
        } catch (RuntimeException invalid) {
            // Invalid cursors never disable the audience or directory checks.
        }
        require(false, 422, "CURSOR");
        throw new IllegalArgumentException();
    }

    @Transactional(
            readOnly = true,
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public LibraryPage page(
            String section,
            String query,
            String folder,
            boolean period,
            boolean currentOnly,
            String cursor,
            int size) {
        require(
                Set.of("all", "favorite", "recent", "views").contains(section)
                        && size >= 1
                        && size <= 50
                        && cursor.length() <= 8192
                        && query.length() <= 512
                        && folder.length() <= 512,
                422,
                "CATALOG");
        var a = actor();
        var places = ReportDirectory.load(db, null);
        var needle = query.strip().toLowerCase(Locale.ROOT);
        var folders =
                places.entrySet().stream()
                        .filter(
                                e ->
                                        e.getValue().visible()
                                                && e.getValue()
                                                        .place()
                                                        .folder()
                                                        .toLowerCase(Locale.ROOT)
                                                        .contains(needle))
                        .map(Map.Entry::getKey)
                        .toList();
        String stamp =
                CatalogCursor.stamp(
                        "library",
                        section,
                        needle,
                        folder,
                        period,
                        currentOnly,
                        catalogVersion(section.equals("recent")));
        var after = position(cursor, stamp);
        int batchSize = Math.max(32, size + 1);
        var items = new ArrayList<LibraryItem>();
        String next = null;
        int bytes = 128;
        boolean prioritize = section.equals("all") && needle.isEmpty();
        while (true) {
            var batch =
                    db.query(
                            """
                with latest as (
                  select distinct on (report_pid) report_pid,title,action,tenant_id,audience,
                    library_period,library_analysis,library_sources,dsl
                  from ab_report_publication where tenant_id=? and env_id=?
                  order by report_pid,generation desc
                ), trusted as materialized (
                  select d.code,d.revision::text version from (
                    select distinct on (code) code,revision,action,tenant_id,env_id
                    from ab_report_dataset_revision where tenant_id=? and env_id=? and action<>'DRAFT'
                    order by code,revision desc
                  ) d join lateral (
                    select certified,data_as_of,freshness_hours from ab_report_dataset_certification x
                    where x.tenant_id=d.tenant_id and x.env_id=d.env_id and x.code=d.code
                      and x.revision=d.revision order by decision desc limit 1
                  ) c on c.certified where d.action<>'WITHDRAW'
                    and c.data_as_of+c.freshness_hours*interval '1 hour'>current_timestamp
                ), ranked as (
                  select p.report_pid,p.title,v.favorite,v.last_seen,
                    case when ? and v.favorite then 0 when ? and v.last_seen is not null then 1 else 2 end priority,
                    case when ? then coalesce((-extract(epoch from v.last_seen)*1000000)::bigint,0) else 0 end activity
                  from ab_report h join latest p on p.report_pid=h.pid and p.tenant_id=h.tenant_id
                  -- The four columns form the primary key. Keep the lookup correlated so
                  -- a custom plan cannot rescan the member's full history for every title.
                  left join lateral (
                    select favorite,last_seen from ab_report_personal v
                    where v.tenant_id=h.tenant_id and v.report_pid=h.pid
                      and v.env_id=? and v.member_id=? limit 1
                  ) v on true
                  where h.tenant_id=? and not h.deleted_flag and h.status in ('draft','active','published')
                    and (not ? or p.library_period) and (not ? or p.library_analysis)
                    and (not ? or (p.library_sources<>'[]'::jsonb and not exists (
                      select 1 from jsonb_array_elements(p.library_sources) src
                      left join trusted t on src->>'kind'='shared' and t.code=src->>'code' and t.version=src->>'version'
                      where t.code is null)))
                    and p.action<>'WITHDRAW' and (not ? or v.favorite) and (not ? or v.last_seen is not null)
                    and (strpos(lower(p.title),?)>0 or h.pid=any(string_to_array(?,','))
                         or exists (select 1 from jsonb_path_query(p.dsl,'$.measures[*].label') label
                                    where strpos(lower(label #>> '{}'),?)>0)) and
                """
                                    + AUDIENCE
                                    + """
                )
                select * from ranked where (priority,activity,title,report_pid)>(?,?,?,?)
                order by priority,activity,title,report_pid limit ?
                """,
                            (r, n) ->
                                    new LibraryCandidate(
                                            new Position(
                                                    r.getInt(5),
                                                    r.getLong(6),
                                                    r.getString(2),
                                                    r.getString(1),
                                                    stamp),
                                            r.getBoolean(3),
                                            r.getTimestamp(4) == null
                                                    ? null
                                                    : r.getTimestamp(4).toInstant()),
                            a.tenantId(),
                            env(a),
                            a.tenantId(),
                            env(a),
                            prioritize,
                            false, // Keep opening a report from moving the default page boundary.
                            section.equals("recent"),
                            env(a),
                            a.memberId(),
                            a.tenantId(),
                            period,
                            section.equals("views"),
                            currentOnly,
                            section.equals("favorite"),
                            section.equals("recent"),
                            needle,
                            needle.isEmpty() ? "" : String.join(",", folders),
                            needle,
                            a.memberId(),
                            after.rank(),
                            after.activity(),
                            after.title(),
                            after.pid(),
                            batchSize);
            if (batch.isEmpty()) break;
            var byId = visibleBatch(batch.stream().map(c -> c.position.pid).toList(), places);
            for (var c : batch) {
                after = c.position;
                var row = byId.get(after.pid);
                if (row == null
                        || (!folder.isEmpty() && !folder.equals(row.place.folder()))
                        || (period && !row.monthQuery)
                        || (currentOnly && !"CURRENT".equals(row.sourceTrust))
                        || ("views".equals(section) && !row.analysis)) continue;
                var item = new LibraryItem(row, c.favorite, c.seen);
                var token =
                        Base64.getUrlEncoder()
                                .withoutPadding()
                                .encodeToString(
                                        security.encode(after)
                                                .getBytes(java.nio.charset.StandardCharsets.UTF_8));
                int length =
                        security.encode(item)
                                        .getBytes(java.nio.charset.StandardCharsets.UTF_8)
                                        .length
                                + 1;
                if (items.size() == size
                        || bytes
                                        + length
                                        + Math.max(token.length(), next == null ? 0 : next.length())
                                > 62000) {
                    require(!items.isEmpty(), 422, "CATALOG_ITEM_SIZE");
                    return new LibraryPage(items, next);
                }
                bytes += length;
                items.add(item);
                next = token;
            }
            if (batch.size() < batchSize) break;
        }
        return new LibraryPage(items, null);
    }

    private List<Reader> catalog(
            String pid, Map<String, ReportDirectory.Access> places, String ids) {
        var identities = new HashMap<String, Set<String>>();
        var a = actor();
        return db
                .query(
                        """
select p.report_pid,p.generation,p.revision,p.title,case when ?::text is null then '[]'::jsonb else
 coalesce((select jsonb_agg(v) from jsonb_array_elements(p.dsl->'parameters') v where v->>'input'='user'),'[]'::jsonb) end params,case when ?::text is not null then p.dsl->'panel' end panel, p.library_fill, p.library_analysis,p.audience::text,
case when trust.total=0 then 'DIRECT'
     when trust.marked<trust.total then 'UNVERIFIED'
     when trust.valid_until<=current_timestamp then 'STALE' else 'CURRENT' end,
case when trust.total=trust.marked then trust.watermark end,p.created_at,
p.library_period
from ab_report h join lateral (
select * from ab_report_publication where tenant_id=h.tenant_id and report_pid=h.pid and env_id=?
order by generation desc limit 1) p on true
left join lateral (
 select count(*) total,count(c.data_as_of) marked,min(c.data_as_of) watermark,
 min(c.data_as_of+c.freshness_hours*interval '1 hour') valid_until
 from jsonb_array_elements(p.library_sources) src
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
                                + (ids == null ? "" : " and h.pid=any(string_to_array(?,','))")
                                + " order by p.title,p.report_pid",
                        (r, n) ->
                                !matches(db, r.getString(9), a.memberId(), identities)
                                        ? null
                                        : new Reader(
                                                r.getString(1),
                                                r.getInt(2),
                                                r.getInt(3),
                                                r.getString(4),
                                                security.parse(
                                                        Objects.toString(r.getString(5), "[]"),
                                                        JsonNode.class),
                                                r.getString(6) == null
                                                        ? null
                                                        : security.parse(
                                                                r.getString(6), JsonNode.class),
                                                r.getBoolean(7),
                                                r.getBoolean(8),
                                                places.getOrDefault(
                                                                r.getString(1),
                                                                ReportDirectory.ROOT)
                                                        .place(),
                                                r.getString(10),
                                                r.getTimestamp(11) == null
                                                        ? null
                                                        : r.getTimestamp(11).toInstant(),
                                                r.getTimestamp(12).toInstant(),
                                                r.getBoolean(13)),
                        ids == null
                                ? new Object[] {
                                    pid, pid, env(a), a.tenantId(), pid, pid, a.memberId()
                                }
                                : new Object[] {
                                    pid, pid, env(a), a.tenantId(), pid, pid, a.memberId(), ids
                                })
                .stream()
                .filter(Objects::nonNull)
                .filter(r -> places.getOrDefault(r.pid(), ReportDirectory.ROOT).visible())
                .toList();
    }

    private String audience(String selection) {
        require(
                selection != null && !selection.isBlank() && selection.length() <= 2048,
                422,
                "AUDIENCE");
        if ("*".equals(selection)) return null;
        if (selection.startsWith("@")) {
            var parts = selection.substring(1).split(":", 2);
            require(
                    parts.length == 2
                            && Set.of("user", "department", "department_tree").contains(parts[0]),
                    422,
                    "AUDIENCE");
            var ids = ReportDirectory.validateSubjects(db, parts[0], parts[1]);
            return "@" + parts[0] + ":" + String.join(",", new TreeSet<>(ids));
        }
        var ids =
                db.queryForList(
                        "select id from ab_role where tenant_id=? and code=?"
                                + " and status='active' and not deleted_flag",
                        Long.class,
                        actor().tenantId(),
                        selection);
        require(ids.size() == 1, 422, "AUDIENCE");
        return ids.getFirst().toString();
    }

    // SQL checks legacy numeric role IDs. Directory identities are fetched once per kind and request.
    static boolean matches(JdbcTemplate db, String scope, long member, Map<String, Set<String>> cache) {
        if (scope == null || !scope.startsWith("@")) return true;
        var parts = scope.substring(1).split(":", 2);
        if (parts.length != 2
                || !Set.of("user", "department", "department_tree").contains(parts[0]))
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
            var requested = AnalysisDrafts.accepted(db,security,pid);
            if (requested != null) {
                require(requested.role().equals(change.role()) && Boolean.TRUE.equals(db.queryForObject(
                        "select exists(select 1 from ab_role where tenant_id=? and id::text=? and pid=?"
                        + " and code=? and name=? and status='active' and not deleted_flag)",
                        Boolean.class, tenant, audience, requested.pid(), requested.role(), requested.name())),
                        409, "DRAFT_READER_MISMATCH");
            }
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
            var proof = doc.path("workbookProof");
            var formulas = doc.has("workbookProof") ? archives.verify(proof,doc) : Map.<String,WorkbookArchive.Expected>of();
            WorkbookProof.check(doc, formulas, () -> datasets.publicationValues(
                    (String) draft.getFirst().get("code"), doc, archives.parameters(proof)));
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

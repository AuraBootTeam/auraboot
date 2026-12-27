package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.report.dataset.DatasetReader;
import com.auraboot.framework.bi.report.dataset.Preparation;
import com.auraboot.framework.bi.report.dataset.ScaledGroup;
import com.auraboot.framework.bi.report.dataset.SharedRow;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.*;

@Service
@RequiredArgsConstructor
public class SharedDatasets {
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final DatasetEngine engine;
    private final DistributedPreparation distributed;

    public record Key(String master, String detail) {}

    public record Join(
            String dataset,
            List<Key> keys,
            boolean unique,
            boolean rejectOrphans,
            boolean fillZero,
            String parent,
            boolean splitEqually,
            String weightField) {
        boolean allocated() {
            return splitEqually || weightField != null;
        }

        public Join(
                String dataset,
                List<Key> keys,
                boolean unique,
                boolean rejectOrphans,
                boolean fillZero,
                String parent) {
            this(dataset, keys, unique, rejectOrphans, fillZero, parent, false, null);
        }

        public Join(
                String dataset,
                List<Key> keys,
                boolean unique,
                boolean rejectOrphans,
                boolean fillZero) {
            this(dataset, keys, unique, rejectOrphans, fillZero, null);
        }
    }

    @Schema(name = "SharedDatasetsPoint")
    public record Point(int x, int y) {}

    public record Ratio(String id, String label, String numerator, String denominator) {}

    @Schema(name = "SharedDatasetsSummary")
    public record Summary(
            String id, String label, String dataset, String field, String op, String basis) {}

    public record Distinct(String id, String label, String dataset, String field) {}

    @Schema(name = "SharedDatasetsStep")
    public record Step(
            String parent,
            String dataset,
            int input,
            int linked,
            int groups,
            List<Key> keys,
            List<String> outputs) {}

    public record Recipe(
            JsonNode document,
            List<Join> joins,
            Map<String, Point> positions,
            List<Ratio> ratios,
            List<Distinct> distincts,
            List<Summary> summaries,
            List<JsonNode> steps,
            boolean distributed) {
        public Recipe(JsonNode doc, List<Join> joins) {
            this(doc, joins, null, null, null, null, null, false);
        }

        public Recipe {
            if (steps == null) steps = List.of();
            if (ratios == null) ratios = List.of();
            if (distincts == null) distincts = List.of();
            if (summaries == null) summaries = List.of();
        }
    }

    @Schema(name = "SharedDatasetsChange")
    public record Change(
            String code, int expected, String action, Integer restore, Recipe recipe) {}

    @Schema(name = "SharedDatasetsEntry")
    public record Entry(
            String code,
            int revision,
            String action,
            String title,
            Integer restoredFrom,
            long author,
            Instant created) {}

    @Schema(name = "SharedDatasetsQuality")
    public record Quality(
            String dataset,
            int rows,
            int matched,
            int missing,
            int orphans,
            int duplicateKeys,
            String cardinality) {}

    public record Check(
            List<JsonNode> fields,
            List<String> grain,
            int count,
            List<Quality> quality,
            List<String> issues,
            List<Map<String, Object>> sample,
            List<Step> plan,
            List<Preparation.Stage> stages,
            ScaledGroup.Cost cost,
            DistributedPreparation.Stats exchange) {}

    private record Result(Check check, List<Map<String, Object>> rows) {}

    public record Version(Recipe recipe, String stamp) {}

    private static final String TABLE = "ab_report_dataset_revision";

    public List<Entry> list(String code) {
        return list(code, false);
    }

    public List<Entry> published() {
        return list(null, true).stream().filter(e -> !"WITHDRAW".equals(e.action())).toList();
    }

    public record ExplorationSource(String code, int revision, String title, Instant published,
            int sources, int steps, int decision, boolean certified, String steward, String grain,
            Instant dataAsOf, int freshnessHours, Instant reviewedAt, String freshness) {}

    public record DatasetCertification(int expected, boolean certified, String steward,
            String grain, Instant dataAsOf, int freshnessHours) {}

    static String freshness(Instant asOf, int hours, Instant now) {
        if (asOf == null || hours <= 0) return "UNKNOWN";
        return asOf.plusSeconds(hours * 3600L).isAfter(now) ? "CURRENT" : "STALE";
    }

    static void validateDecision(DatasetCertification c, Instant now) {
        require(c.expected() >= 0 && c.expected() < Integer.MAX_VALUE, 422, "BAD_DECISION");
        if (!c.certified()) return;
        require(c.steward() != null && !c.steward().isBlank() && c.steward().length() <= 80
                        && c.grain() != null && !c.grain().isBlank() && c.grain().length() <= 160
                        && c.dataAsOf() != null && !c.dataAsOf().isAfter(now)
                        && c.freshnessHours() >= 1 && c.freshnessHours() <= 8760
                        && !c.dataAsOf().isBefore(Instant.EPOCH),
                422, "CERTIFICATION_DETAILS");
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public int certify(String code, int revision, DatasetCertification c) {
        validateDecision(c, Instant.now());
        var a = actor();
        var head = list(code).stream().filter(e -> !"DRAFT".equals(e.action())).findFirst();
        require(head.isPresent() && head.get().revision() == revision
                        && !"WITHDRAW".equals(head.get().action()), 409, "STALE_RELEASE");
        if (c.certified()) {
            require(publishedCheck(code, revision).issues().isEmpty(), 422, "QUALITY_FAILED");
        }
        int inserted = db.update("""
                insert into ab_report_dataset_certification
                (tenant_id,env_id,code,revision,decision,reviewer,certified,steward,grain,data_as_of,freshness_hours)
                select ?,?,?,?,?,?,?,?,?,?,?
                where (select coalesce(max(decision),0) from ab_report_dataset_certification
                       where tenant_id=? and env_id=? and code=? and revision=?)=?
                on conflict do nothing
                """, a.tenantId(), env(a), code, revision, c.expected()+1, a.memberId(), c.certified(),
                c.certified() ? c.steward().strip() : "", c.certified() ? c.grain().strip() : "",
                c.certified() ? java.sql.Timestamp.from(c.dataAsOf()) : null,
                c.certified() ? c.freshnessHours() : 0, a.tenantId(), env(a), code, revision, c.expected());
        require(inserted == 1, 409, "STALE_DECISION");
        return c.expected()+1;
    }

    /**
     * Project only source bindings for access checks. Never evaluate recipes to list the catalog.
     */
    public record SourcePage(List<ExplorationSource> items, String next) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public SourcePage discover(
            java.util.function.Function<Set<String>, java.util.function.Predicate<JsonNode>>
                    authorize,
            String query,
            String filter,
            String code,
            String cursor,
            int size) {
        CatalogCursor.validate(size, query, cursor);
        require(
                code.length() <= 256
                        && Set.of("all", "certified", "CURRENT", "STALE", "UNKNOWN")
                                .contains(filter),
                422,
                "CATALOG");
        var actor = actor();
        var now = Instant.now();
        var version =
                db.queryForObject(
                        """
            select concat_ws('/',count(*),max(created_at),
              (select concat_ws('/',count(*),max(reviewed_at),count(*) filter(where data_as_of+freshness_hours*interval '1 hour'>now()))
               from ab_report_dataset_certification where tenant_id=? and env_id=?))
            from ab_report_dataset_revision where tenant_id=? and env_id=? and action<>'DRAFT'
            """,
                        String.class,
                        actor.tenantId(),
                        env(actor),
                        actor.tenantId(),
                        env(actor));
        String stamp = CatalogCursor.stamp("datasets", version, query, filter, code);
        var after = CatalogCursor.read(security, cursor, stamp);
        var items = new ArrayList<ExplorationSource>();
        int bytes = 128;
        String next = null;
        int batch = Math.max(32, size + 1);
        // Advance over denied candidates, never expose their IDs or count.
        while (true) {
            var result = new ArrayList<ExplorationSource>();
            var queries = new HashSet<String>();
            var sourcesByCode = new HashMap<String, JsonNode>();
            db.query(
                    """
                select r.code, r.revision, r.title,
                       jsonb_path_query_array(definition, '$.document.datasets[*].source'),
                       r.created_at, jsonb_array_length(definition->'steps'),
                       c.decision, c.certified, c.steward, c.grain, c.data_as_of, c.freshness_hours, c.reviewed_at
                from (select distinct on (code) tenant_id, env_id, code, revision, action, title, definition, created_at
                      from ab_report_dataset_revision
                      where tenant_id=? and env_id=? and action<>'DRAFT'
                      order by code, revision desc) r
                left join lateral (select * from ab_report_dataset_certification x
                    where x.tenant_id=r.tenant_id and x.env_id=r.env_id and x.code=r.code
                    and x.revision=r.revision order by decision desc limit 1) c on true
                where action in ('PUBLISH','ROLLBACK') and (r.title,r.code)>(?,?)
                and (?='' or r.code=?)
                and (?='' or exists(select 1 from unnest(array[r.title,r.code,c.grain,c.steward]) field
                    where strpos(lower(normalize(field,NFKC)),lower(normalize(?,NFKC)))>0))
                and case ? when 'all' then true when 'certified' then c.certified
                    when 'UNKNOWN' then c.data_as_of is null or c.freshness_hours<=0
                    when 'CURRENT' then c.freshness_hours>0 and c.data_as_of+c.freshness_hours*interval '1 hour'>?
                    else c.freshness_hours>0 and c.data_as_of+c.freshness_hours*interval '1 hour'<=? end
                and jsonb_array_length(jsonb_path_query_array(definition,'$.document.datasets[*].source'))>0
                order by r.title,r.code limit ?
                """,
                    row -> {
                        var sources = security.parse(row.getString(4), JsonNode.class);
                        if (sources.isEmpty()) return;
                        for (var source : sources) {
                            if ("namedQuery".equals(source.path("kind").asText())) {
                                queries.add(source.path("queryCode").asText());
                            }
                        }
                        sourcesByCode.put(row.getString(1), sources);
                        var asOf = row.getTimestamp("data_as_of");
                        var reviewed = row.getTimestamp("reviewed_at");
                        Instant when = asOf == null ? null : asOf.toInstant();
                        int hours = row.getInt("freshness_hours");
                        result.add(
                                new ExplorationSource(
                                        row.getString(1),
                                        row.getInt(2),
                                        row.getString(3),
                                        row.getTimestamp("created_at").toInstant(),
                                        sources.size(),
                                        row.getInt(6),
                                        row.getInt("decision"),
                                        row.getBoolean("certified"),
                                        row.getString("steward"),
                                        row.getString("grain"),
                                        when,
                                        hours,
                                        reviewed == null ? null : reviewed.toInstant(),
                                        freshness(when, hours, now)));
                    },
                    actor.tenantId(),
                    env(actor),
                    after.title(),
                    after.key(),
                    code,
                    code,
                    query.strip(),
                    query.strip(),
                    filter,
                    java.sql.Timestamp.from(now),
                    java.sql.Timestamp.from(now),
                    batch);
            var readable = authorize.apply(queries);
            for (var card : result) {
                after = new CatalogCursor(stamp, card.title(), card.code());
                boolean allowed = true;
                for (var source : sourcesByCode.get(card.code()))
                    if (!readable.test(source)) {
                        allowed = false;
                        break;
                    }
                if (!allowed) continue;
                int length = CatalogCursor.bytes(security, card);
                if (items.size() == size
                        || bytes + length + (next == null ? 0 : next.length()) > 60000) {
                    require(!items.isEmpty(), 422, "CATALOG_ITEM_SIZE");
                    return new SourcePage(items, next);
                }
                bytes += length;
                items.add(card);
                next = after.token(security);
            }
            if (result.size() < batch) return new SourcePage(items, null);
        }
    }

    private List<Entry> list(String code, boolean published) {
        var a = actor();
        return db.query(
                "select "
                        + (code == null ? "distinct on (code) " : "")
                        + "code,revision,action,title,restored_from,author,created_at from "
                        + TABLE
                        + " where tenant_id=? and env_id=? and (?::text is null or code=?) "
                        + (published ? "and action<>'DRAFT' " : "")
                        + " order by"
                        + " code,revision desc",
                (r, i) ->
                        new Entry(
                                r.getString(1),
                                r.getInt(2),
                                r.getString(3),
                                r.getString(4),
                                (Integer) r.getObject(5),
                                r.getLong(6),
                                r.getTimestamp(7).toInstant()),
                a.tenantId(),
                env(a),
                code,
                code);
    }

    static Version load(
            JdbcTemplate db, RunSecurity security, String code, int revision, boolean published) {
        var a = actor();
        var items =
                db.query(
                        "select definition,source_stamp,action from "
                                + TABLE
                                + " where tenant_id=? and env_id=? and code=? and revision=?",
                        (r, i) -> {
                            require(
                                    !published
                                            || Set.of("PUBLISH", "ROLLBACK")
                                                    .contains(r.getString(3)),
                                    409,
                                    "UNPUBLISHED_DATASET");
                            return new Version(
                                    security.parse(r.getString(1), Recipe.class), r.getString(2));
                        },
                        a.tenantId(),
                        env(a),
                        code,
                        revision);
        require(!items.isEmpty(), 404, "DATASET_NOT_FOUND");
        return items.getFirst();
    }

    public Recipe get(String code, int revision) {
        return load(db, security, code, revision, false).recipe();
    }

    static Version resolve(JdbcTemplate db, RunSecurity security, JsonNode src) {
        String code = src.path("code").asText();
        int rev = src.path("version").asInt();
        var a = actor();
        var v = load(db, security, code, rev, true);
        require(
                Boolean.TRUE.equals(
                        db.queryForObject(
                                "select not exists(select 1 from "
                                        + TABLE
                                        + " where tenant_id=? and env_id=? and code=? and"
                                        + " revision>? and action='WITHDRAW')",
                                Boolean.class,
                                a.tenantId(),
                                env(a),
                                code,
                                rev)),
                410,
                "DATASET_WITHDRAWN");
        require(
                Objects.equals(
                        v.stamp(),
                        security.sourceStamp(
                                a.tenantId(), security.references(v.recipe().document()))),
                409,
                "DATASET_SOURCE_DRIFT");
        return v;
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Check preflight(Recipe recipe, Integer through) {
        return evaluate(recipe, true, through).check();
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 40)
    public int change(Change cmd) {
        var a = actor();
        require(
                cmd.code() != null
                        && cmd.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}")
                        && cmd.action() != null
                        && Set.of("PUBLISH", "ROLLBACK", "WITHDRAW", "DRAFT")
                                .contains(cmd.action()),
                400,
                "DATASET_CHANGE");
        var history = list(cmd.code());
        int rev = history.isEmpty() ? 0 : history.getFirst().revision();
        require(rev == cmd.expected(), 409, "REVISION_CONFLICT");
        boolean rollback = "ROLLBACK".equals(cmd.action()),
                withdraw = "WITHDRAW".equals(cmd.action());
        require(!rollback || cmd.restore() != null, 400, "RESTORE_REQUIRED");
        if (withdraw)
            require(
                    history.stream()
                            .filter(v -> !"DRAFT".equals(v.action()))
                            .findFirst()
                            .filter(v -> !"WITHDRAW".equals(v.action()))
                            .isPresent(),
                    409,
                    "UNPUBLISHED_DATASET");
        Recipe recipe =
                rollback
                        ? load(db, security, cmd.code(), cmd.restore(), true).recipe()
                        : withdraw ? get(cmd.code(), rev) : cmd.recipe();
        validate(recipe);
        com.auraboot.framework.bi.report.compiler.ReportCompiler.compile(recipe.document());
        String stamp = null;
        if (!withdraw && !"DRAFT".equals(cmd.action())) {
            stamp = security.sourceStamp(a.tenantId(), security.references(recipe.document()));
            var result = evaluate(recipe).check();
            require(result.issues().isEmpty(), 422, "QUALITY_FAILED");
            require(
                    stamp.equals(
                            security.sourceStamp(
                                    a.tenantId(), security.references(recipe.document()))),
                    409,
                    "DATASET_SOURCE_DRIFT");
        }
        int inserted =
                db.update(
                        "insert into "
                                + TABLE
                                + " (tenant_id,env_id,code,revision,action,title,definition,author,restored_from,source_stamp)"
                                + " values (?,?,?,?,?,?,?::jsonb,?,?,?) on conflict do nothing",
                        a.tenantId(),
                        env(a),
                        cmd.code(),
                        rev + 1,
                        cmd.action(),
                        recipe.document().path("title").asText(),
                        security.encode(recipe),
                        a.memberId(),
                        rollback ? cmd.restore() : null,
                        stamp);
        require(inserted == 1, 409, "REVISION_CONFLICT");
        return rev + 1;
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Check publishedCheck(String code, int revision) {
        var src = JsonNodeFactory.instance.objectNode().put("code", code).put("version", revision);
        return evaluate(resolve(db, security, src).recipe()).check();
    }

    static void validate(Recipe recipe) {
        require(
                recipe != null && recipe.document() != null && recipe.joins() != null,
                400,
                "DATASET_REQUIRED");
        var doc = recipe.document();
        var sets = doc.path("datasets");
        require(
                "block".equals(doc.at("/layout/kind").asText())
                        && sets.isArray()
                        && sets.size() > 0
                        && sets.size() <= 8
                        && recipe.joins().size() == sets.size() - 1
                        && doc.path("parameters").isEmpty()
                        && doc.path("title").asText().length() <= 128,
                422,
                "DATASET_SHAPE");
        order(recipe);
        Preparation.validateSteps(recipe.steps);
        var append = appended(recipe);
        for (var id : append) {
            require(
                    recipe.joins.stream().anyMatch(j -> id.equals(j.dataset))
                            && recipe.joins.stream().noneMatch(j -> id.equals(j.parent)),
                    422,
                    "PREP_SOURCE");
            for (var m : doc.path("measures"))
                require(!id.equals(m.path("dataset").asText()), 422, "PREP_MEASURE");
            require(
                    recipe.distincts.stream().noneMatch(d -> d == null || id.equals(d.dataset))
                            && recipe.summaries.stream()
                                    .noneMatch(d -> d == null || id.equals(d.dataset)),
                    422,
                    "PREP_MEASURE");
        }
        require(
                recipe.ratios.size() + recipe.distincts.size() + recipe.summaries.size() <= 32,
                422,
                "CALC_LIMIT");
        if (recipe.positions != null)
            require(
                    recipe.positions.size() <= 8
                            && recipe.positions.values().stream()
                                    .allMatch(
                                            p ->
                                                    p != null
                                                            && p.x >= 0
                                                            && p.y >= 0
                                                            && p.x <= 5000
                                                            && p.y <= 5000),
                    422,
                    "POSITION");
        for (var j : recipe.joins()) {
            require(
                    j != null
                            && j.keys() != null
                            && !j.keys().isEmpty()
                            && j.keys().size() <= 64
                            && j.keys().stream()
                                    .allMatch(
                                            k ->
                                                    k != null
                                                            && k.master() != null
                                                            && k.detail() != null),
                    422,
                    "JOIN_KEYS");
            if (j.weightField != null)
                require(
                        !j.splitEqually && !j.weightField.isBlank() && !append.contains(j.dataset),
                        422,
                        "BRIDGE_WEIGHT_FIELD");
        }
        for (var ds : sets)
            require(
                    Set.of("model", "namedQuery", "semantic")
                            .contains(ds.at("/source/kind").asText()),
                    422,
                    "DATASET_NESTING");
        for (var m : doc.path("measures"))
            require(
                    Set.of("metric", "aggregate", "countRows").contains(m.path("kind").asText()),
                    422,
                    "DATASET_MEASURE");
    }

    static List<Object> tuple(Map<String, Object> row, List<String> keys) {
        var key = keys.stream().map(row::get).toList();
        require(!key.contains(null), 422, "NULL_JOIN_KEY");
        return key;
    }

    static List<String> ids(JsonNode items) {
        var ids = new ArrayList<String>();
        items.forEach(n -> ids.add(n.asText()));
        return ids;
    }

    static String field(JsonNode ds, String id) {
        for (var f : ds.path("fields"))
            if (f.path("id").asText().equals(id) && !f.path("nullable").asBoolean())
                return f.path("type").asText();
        throw new Problem(422, "JOIN_KEY");
    }

    // Give residual minor units to the first owners in business-key order.
    static BigDecimal share(BigDecimal amount, int owners, int rank) {
        if (owners == 1) return amount;
        int scale = Math.max(2, amount.scale());
        var qr =
                amount.setScale(scale)
                        .unscaledValue()
                        .divideAndRemainder(java.math.BigInteger.valueOf(owners));
        return new BigDecimal(
                rank < qr[1].abs().intValueExact()
                        ? qr[0].add(java.math.BigInteger.valueOf(amount.signum()))
                        : qr[0],
                scale);
    }

    private static Comparator<Integer> ownerOrder(
            List<Map<String, Object>> rows, List<String> grain) {
        return (a, b) -> {
            for (var field : grain) {
                int cmp =
                        String.valueOf(rows.get(a).get(field))
                                .compareTo(String.valueOf(rows.get(b).get(field)));
                if (cmp != 0) return cmp;
            }
            return Integer.compare(a, b);
        };
    }

    static Quality inspect(
            Join j,
            List<Map<String, Object>> master,
            List<Map<String, Object>> detail,
            JsonNode root,
            JsonNode ds,
            List<String> issues) {
        require(j.keys() != null && !j.keys().isEmpty() && j.keys().size() <= 64, 422, "JOIN_KEYS");
        var left = j.keys().stream().map(Key::master).toList();
        var right = j.keys().stream().map(Key::detail).toList();
        require(
                new HashSet<>(left).size() == left.size()
                        && new HashSet<>(right).size() == right.size(),
                422,
                "JOIN_DUPLICATE");
        for (var k : j.keys())
            require(field(root, k.master()).equals(field(ds, k.detail())), 422, "JOIN_TYPE");
        if (j.weightField != null) {
            boolean numeric = false;
            for (var f : root.path("fields"))
                if (j.weightField.equals(f.path("id").asText()))
                    numeric = Set.of("decimal", "integer").contains(f.path("type").asText());
            require(numeric && !j.splitEqually, 422, "BRIDGE_WEIGHT_FIELD");
        }
        var keys = new HashSet<List<Object>>();
        for (var row : master) keys.add(tuple(row, left));
        boolean many = keys.size() != master.size();
        if (many && !j.allocated()) issues.add("MASTER_DUPLICATE");
        var seen = new HashSet<List<Object>>();
        int orphans = 0, duplicates = 0;
        for (var row : detail) {
            var key = tuple(row, right);
            if (!keys.contains(key)) orphans++;
            if (!seen.add(key)) duplicates++;
        }
        int matched = (int) keys.stream().filter(seen::contains).count();
        if (j.unique() && duplicates > 0) issues.add(j.dataset() + "/CARDINALITY");
        if (j.rejectOrphans() && orphans > 0) issues.add(j.dataset() + "/ORPHAN_DETAIL");
        return new Quality(
                j.dataset(),
                detail.size(),
                matched,
                keys.size() - matched,
                orphans,
                duplicates,
                master.isEmpty() || detail.isEmpty()
                        ? "?"
                        : (many ? "N" : "1") + ":" + (duplicates > 0 ? "N" : "1"));
    }

    static Set<String> appended(Recipe r) {
        var ids = new HashSet<String>();
        for (var step : r.steps)
            if ("append".equals(step.path("kind").asText()))
                require(ids.add(step.path("dataset").asText()), 422, "PREP_SOURCE");
        return ids;
    }

    static List<Join> order(Recipe recipe) {
        var sets = recipe.document.path("datasets");
        String root = sets.get(0).path("id").asText();
        var ids = new HashSet<String>();
        sets.forEach(d -> ids.add(d.path("id").asText()));
        var done = new HashSet<String>();
        done.add(root);
        var ordered = new ArrayList<Join>();
        var pending = new ArrayList<>(recipe.joins);
        while (!pending.isEmpty()) {
            int before = pending.size();
            var it = pending.iterator();
            while (it.hasNext()) {
                var edge = it.next();
                require(edge != null && ids.contains(edge.dataset), 422, "JOIN_SOURCE");
                if (edge.parent != null && !done.contains(edge.parent)) continue;
                require(done.add(edge.dataset), 422, "JOIN_PARENT");
                ordered.add(edge);
                it.remove();
            }
            require(before != pending.size(), 422, "JOIN_CYCLE");
        }
        require(done.size() == sets.size(), 422, "JOIN_SOURCE");
        return ordered;
    }

    static void output(List<JsonNode> fields, Set<String> names, String id, String label) {
        require(
                id != null
                        && id.matches("[A-Za-z][A-Za-z0-9_]{0,63}")
                        && names.add(id)
                        && label != null
                        && !label.isBlank()
                        && label.length() <= 128,
                422,
                "OUTPUT_COLLISION");
        fields.add(
                JsonNodeFactory.instance
                        .objectNode()
                        .put("id", id)
                        .put("label", label)
                        .put("nullable", true)
                        .put("type", "decimal"));
    }

    private Result evaluate(Recipe recipe) {
        return evaluate(recipe, false, null);
    }

    private Result evaluate(Recipe recipe, boolean preview, Integer through) {
        validate(recipe);
        var doc = recipe.document();
        if (recipe.steps.stream().anyMatch(s -> s.path("scaled").asBoolean())) {
            require(
                    !recipe.distributed
                            && recipe.steps.size() == 1
                            && "group".equals(recipe.steps.getFirst().path("kind").asText())
                            && recipe.joins.isEmpty()
                            && recipe.ratios.isEmpty()
                            && recipe.distincts.isEmpty()
                            && recipe.summaries.isEmpty()
                            && (through == null || through == 0 || through == 1),
                    422,
                    "PREP_SCALE_SHAPE");
            var scaled = engine.grouped(doc, recipe.steps.getFirst(), preview, through);
            var out = scaled.result().table();
            int n = scaled.cost().inputRows();
            var plan =
                    List.of(
                            new Step(
                                    null,
                                    doc.at("/datasets/0/id").asText(),
                                    n,
                                    n,
                                    out.rows().size(),
                                    List.of(),
                                    out.grain()));
            return new Result(
                    new Check(
                            out.fields(),
                            out.grain(),
                            Integer.valueOf(0).equals(through) ? n : out.rows().size(),
                            List.of(),
                            List.of(),
                            out.rows().stream().limit(20).toList(),
                            plan,
                            scaled.result().stages(),
                            scaled.cost(),
                            null),
                    out.rows());
        }
        var facts =
                engine.blocks(new DatasetEngine.Trial("datasetPreview", doc, Map.of(), null, null));
        return transform(recipe, preview, through, facts::rows);
    }

    private Result transform(
            Recipe recipe,
            boolean preview,
            Integer through,
            java.util.function.Function<String, List<Map<String, Object>>> inputRows) {
        var doc = recipe.document();
        var sets = doc.path("datasets");
        var root = sets.get(0);
        var rows = new ArrayList<Map<String, Object>>();
        String main = root.path("id").asText();
        var owners = new HashMap<String, List<Integer>>();
        var roots = new ArrayList<Integer>();
        for (var r : inputRows.apply(main)) {
            var row = new SharedRow();
            row.putAll(r);
            roots.add(rows.size());
            rows.add(row);
        }
        owners.put(main, roots);
        var sources = new HashMap<String, JsonNode>();
        sets.forEach(ds -> sources.put(ds.path("id").asText(), ds));
        var plan = new ArrayList<Step>();
        plan.add(
                new Step(
                        null,
                        main,
                        rows.size(),
                        rows.size(),
                        rows.size(),
                        List.of(),
                        ids(root.path("grain"))));
        var issues = new ArrayList<String>();
        var quality = new ArrayList<Quality>();
        var fields = new ArrayList<JsonNode>();
        var names = new HashSet<String>();
        for (var f : root.path("fields")) {
            fields.add(f);
            names.add(f.path("id").asText());
        }
        for (var m : doc.path("measures")) {
            if (m.path("dataset").equals(root.path("id")) && !m.has("metricCode")) continue;
            String id = m.path("id").asText();
            require(names.add(id), 422, "OUTPUT_COLLISION");
            fields.add(
                    JsonNodeFactory.instance
                            .objectNode()
                            .put("id", id)
                            .put("label", m.path("label").asText())
                            .put("nullable", true)
                            .put("type", "decimal"));
        }
        for (var d : recipe.distincts) {
            require(
                    d != null
                            && sources.containsKey(d.dataset)
                            && idsAsNodes(sources.get(d.dataset).path("fields")).stream()
                                    .anyMatch(f -> f.path("id").asText().equals(d.field)),
                    422,
                    "DISTINCT_FIELD");
            output(fields, names, d.id, d.label);
        }
        Map<String, Summary> summaries = new HashMap<>();
        for (var summary : recipe.summaries) {
            require(
                    summary != null
                            && summary.dataset != null
                            && sources.containsKey(summary.dataset)
                            && summary.op != null
                            && Set.of("opening", "closing", "weighted").contains(summary.op),
                    422,
                    "SUMMARY_INPUT");
            var types = new HashMap<String, String>();
            for (var f : sources.get(summary.dataset).path("fields"))
                types.put(f.path("id").asText(), f.path("type").asText());
            var numbers = Set.of("decimal", "integer");
            require(
                    numbers.contains(types.getOrDefault(summary.field, ""))
                            && ("weighted".equals(summary.op)
                                    ? numbers.contains(types.getOrDefault(summary.basis, ""))
                                    : "date".equals(types.get(summary.basis))),
                    422,
                    "SUMMARY_FIELD");
            output(fields, names, summary.id, summary.label);
            summaries.put(summary.id, summary);
        }
        var additive = new HashSet<String>();
        for (var f : root.path("fields"))
            if (Set.of("decimal", "integer").contains(f.path("type").asText()))
                additive.add(f.path("id").asText());
        for (var m : doc.path("measures"))
            if (m.has("metricCode")
                    || "countRows".equals(m.path("kind").asText())
                    || "sum".equals(m.path("op").asText())) additive.add(m.path("id").asText());
        for (var r : recipe.ratios) {
            require(
                    r != null
                            && additive.contains(r.numerator)
                            && additive.contains(r.denominator)
                            && names.contains(r.numerator)
                            && names.contains(r.denominator),
                    422,
                    "RATIO_OPERAND");
            output(fields, names, r.id, r.label);
        }
        require(
                fields.size() <= 128 && (long) rows.size() * fields.size() <= 1000000,
                413,
                "OUTPUT_BUDGET");
        for (var source : sources.keySet()) {
            var data = inputRows.apply(source);
            // A scalar-only semantic ratio cannot be re-aggregated without its components.
            require(
                    data.size() <= 1
                            || !(data.getFirst() instanceof SharedRow row
                                    && row.requiresExactLevel()),
                    422,
                    "METRIC_GRAIN");
        }
        for (var d : recipe.distincts)
            if (main.equals(d.dataset)) {
                for (var row : rows) {
                    var part = new SharedRow.Part("distinct");
                    part.add(row.get(d.field));
                    ((SharedRow) row).bind(d.id, part, false);
                }
            }
        for (var summary : recipe.summaries)
            if (main.equals(summary.dataset))
                for (var row : rows) {
                    var part = new SharedRow.Part(summary.op);
                    part.observe(row.get(summary.field), row.get(summary.basis));
                    ((SharedRow) row).bind(summary.id, part, false);
                }
        long budget = 2500000;
        var extra = new HashMap<String, Preparation.Table>();
        for (String id : appended(recipe)) {
            var ds = sources.get(id);
            extra.put(
                    id,
                    new Preparation.Table(
                            idsAsNodes(ds.path("fields")),
                            ids(ds.path("grain")),
                            inputRows.apply(id)));
        }
        for (var j : order(recipe)) {
            if (extra.containsKey(j.dataset)) continue;
            String id = j.dataset, parent = j.parent == null ? main : j.parent;
            var left = j.keys.stream().map(Key::master).toList();
            var right = j.keys.stream().map(Key::detail).toList();
            var parents = inputRows.apply(parent);
            var children = inputRows.apply(id);
            var ops = new LinkedHashMap<String, String>();
            var inputs = new HashMap<String, String>();
            for (var m : doc.path("measures"))
                if (id.equals(m.path("dataset").asText())) {
                    String key = m.path("id").asText();
                    ops.put(key, m.path("op").asText(m.path("kind").asText()));
                    inputs.put(key, m.path("field").asText(key));
                }
            for (var d : recipe.distincts)
                if (id.equals(d.dataset)) {
                    ops.put(d.id, "distinct");
                    inputs.put(d.id, d.field);
                }
            for (var summary : recipe.summaries)
                if (id.equals(summary.dataset)) {
                    ops.put(summary.id, summary.op);
                    inputs.put(summary.id, summary.field);
                }
            require(
                    !ops.isEmpty() || recipe.joins.stream().anyMatch(e -> id.equals(e.parent)),
                    422,
                    "DETAIL_MEASURE");
            budget -=
                    (long) (parents.size() + children.size()) * left.size()
                            + (long) children.size() * ops.size();
            require(budget >= 0, 413, "OUTPUT_BUDGET");
            quality.add(
                    inspect(j, parents, children, sources.get(parent), sources.get(id), issues));
            if (j.allocated())
                require(
                        !j.unique
                                && recipe.joins.stream().noneMatch(e -> id.equals(e.parent))
                                && ops.values().stream().allMatch("sum"::equals),
                        422,
                        "BRIDGE_SUM_LEAF");
            var index = new HashMap<List<Object>, BridgeOwners>();
            var order = ownerOrder(rows, ids(root.path("grain")));
            for (int i = 0; i < parents.size(); i++) {
                int owner = owners.get(parent).get(i);
                if (owner < 0) continue;
                var record = parents.get(i);
                index.computeIfAbsent(tuple(record, left), k -> new BridgeOwners(order))
                        .add(
                                owner,
                                j.weightField == null ? BigDecimal.ONE : record.get(j.weightField));
            }
            if (j.weightField != null) index.values().forEach(BridgeOwners::validate);
            var links = new ArrayList<Integer>();
            owners.put(id, links);
            var groups = new HashMap<Integer, Map<String, SharedRow.Part>>();
            int linked = 0;
            for (var row : children) {
                var bridge = index.get(tuple(row, right));
                Set<Integer> recipients = bridge == null ? Set.of() : bridge.ids();
                links.add(recipients.size() == 1 ? recipients.iterator().next() : -1);
                if (recipients.isEmpty() || (!j.allocated() && recipients.size() > 1)) continue;
                linked++;
                budget -= (long) (recipients.size() - 1) * ops.size();
                require(budget >= 0, 413, "OUTPUT_BUDGET");
                Map<String, BigDecimal[]> allocated = null;
                if (j.weightField != null) {
                    allocated = new HashMap<>();
                    for (var entry : inputs.entrySet()) {
                        var value = row.get(entry.getValue());
                        if (value != null)
                            allocated.put(
                                    entry.getKey(), bridge.split(new BigDecimal(value.toString())));
                    }
                }
                int rank = 0;
                for (var owner : recipients) {
                    var parts = groups.computeIfAbsent(owner, k -> new HashMap<>());
                    for (var entry : ops.entrySet()) {
                        var key = entry.getKey();
                        var op = entry.getValue();

                        var part = parts.computeIfAbsent(key, k -> new SharedRow.Part(op));
                        Object v = row.get(inputs.get(key));
                        if (allocated != null && v != null) v = allocated.get(key)[rank];
                        else if (j.splitEqually && v != null)
                            v = share(new BigDecimal(v.toString()), recipients.size(), rank);
                        if (summaries.containsKey(key))
                            part.observe(v, row.get(summaries.get(key).basis));
                        else
                            part.add(
                                    op.equals("countRows") || op.equals("count") && v != null
                                            ? 1
                                            : v);
                    }
                    rank++;
                }
            }
            for (int i = 0; i < rows.size(); i++) {
                var parts = groups.get(i);
                for (var entry : ops.entrySet()) {
                    var key = entry.getKey();
                    var row = (SharedRow) rows.get(i);
                    if (parts == null && !j.fillZero) row.put(key, null);
                    else
                        row.bind(
                                key,
                                parts == null
                                        ? new SharedRow.Part(entry.getValue())
                                        : parts.get(key),
                                j.fillZero && !summaries.containsKey(key));
                }
            }
            plan.add(
                    new Step(
                            parent,
                            id,
                            children.size(),
                            linked,
                            groups.size(),
                            j.keys,
                            List.copyOf(ops.keySet())));
        }
        for (var row : rows)
            for (var r : recipe.ratios) ((SharedRow) row).ratio(r.id, r.numerator, r.denominator);
        var exchange =
                recipe.distributed
                        ? distributed.execute(
                                recipe,
                                new Preparation.Table(fields, ids(root.path("grain")), rows),
                                extra,
                                through,
                                preview)
                        : null;
        var prepared =
                exchange != null
                        ? exchange.result()
                        : through != null
                                ? Preparation.prefix(
                                        new Preparation.Table(
                                                fields, ids(root.path("grain")), rows),
                                        extra,
                                        recipe.steps,
                                        doc.path("policy"),
                                        through)
                                : Preparation.run(
                                        new Preparation.Table(
                                                fields, ids(root.path("grain")), rows),
                                        extra,
                                        recipe.steps,
                                        doc.path("policy"),
                                        preview);
        var out = prepared.table();
        return new Result(
                new Check(
                        out.fields(),
                        out.grain(),
                        out.rows().size(),
                        quality,
                        issues,
                        out.rows().stream().limit(20).toList(),
                        plan,
                        prepared.stages(),
                        null,
                        exchange == null ? null : exchange.stats()),
                out.rows());
    }

    public List<Map<String, Object>> read(JsonNode dataset, int budget) {
        var v = resolve(db, security, dataset.path("source"));
        var result = evaluate(v.recipe());
        require(result.check.issues.isEmpty(), 422, "QUALITY_FAILED");
        require(result.rows.size() <= budget, 413, "OUTPUT_BUDGET");
        require(
                result.check.fields.equals(idsAsNodes(dataset.path("fields")))
                        && result.check.grain.equals(ids(dataset.path("grain"))),
                409,
                "OUTPUT_SHAPE");
        return result.rows;
    }

    public record Trace(String model, List<Map<String, Object>> rows, boolean unique) {}

    static BigDecimal measure(List<Map<String, Object>> rows, String field, String op) {
        require(
                Set.of("sum", "count", "countRows", "min", "max", "avg").contains(op),
                422,
                "TRACE_OPERATOR");
        return DatasetReader.traceMeasure(rows, field, op);
    }

    private static boolean traceMetric(JsonNode f, String field, String op) {
        return field.equals(f.path("id").asText())
                && ("count".equals(op)
                        || Set.of("decimal", "number", "integer")
                                .contains(f.path("type").asText()));
    }

    private static boolean preservesIdentity(JsonNode step, int inputs) {
        return switch (step.path("kind").asText()) {
            case "clean", "filter", "calculate", "sort", "append" -> true;
            case "group" -> inputs == 1;
            default -> false;
        };
    }

    // One repeatable snapshot. Replay the existing transformation in memory, never
    // issue a new source query per candidate. Marginal effects are not additive.
    @Transactional(
            propagation = Propagation.REQUIRES_NEW,
            isolation = Isolation.REPEATABLE_READ,
            readOnly = true,
            timeout = 30)
    public Trace trace(JsonNode ds, DatasetReader reader) {
        var recipe = resolve(db, security, ds.path("source")).recipe();
        validate(recipe);
        require(
                !recipe.distributed
                        && recipe.steps.stream().noneMatch(s -> s.path("scaled").asBoolean()),
                422,
                "TRACE_EXTERNAL_PLAN");
        var inputs = new LinkedHashMap<String, List<Map<String, Object>>>();
        var identities = new IdentityHashMap<Map<String, Object>, String>();
        var models = new HashMap<String, String>();
        for (var source : recipe.document.path("datasets")) {
            var id = source.path("id").asText();
            require("model".equals(source.at("/source/kind").asText()), 422, "NO_RECORD_SOURCE");
            // Only commute filters across a pure ordering. Never change join or group semantics.
            if (recipe.document.path("datasets").size() == 1
                    && recipe.joins.isEmpty()
                    && recipe.ratios.isEmpty()
                    && recipe.distincts.isEmpty()
                    && recipe.summaries.isEmpty()
                    && recipe.steps.stream()
                            .allMatch(step -> "sort".equals(step.path("kind").asText()))) {
                var narrowed = (com.fasterxml.jackson.databind.node.ObjectNode) source.deepCopy();
                ds.path("filters").forEach(filter -> narrowed.withArray("filters").add(filter));
                source = narrowed;
            }
            try {
                var rows = reader.traceInput(source, identities);
                require(
                        rows.stream().map(identities::get).distinct().count() == rows.size(),
                        422,
                        "TRACE_IDENTITY");
                inputs.put(id, rows);
            } catch (com.auraboot.framework.exception.BusinessException e) {
                if ("RESULT_LIMIT".equals(e.getMessage()))
                    throw new RunProtocol.Problem(413, "TRACE_INPUT_LIMIT");
                throw e;
            }
            models.put(id, source.at("/source/modelCode").asText());
            TraceEvidence.inputs(identities.size());
        }
        // Collect stage counters once. Never return intermediate samples to a viewer.
        var baseline = transform(recipe, true, null, inputs::get);
        require(baseline.check.issues.isEmpty(), 422, "QUALITY_FAILED");
        require(
                baseline.check.fields.equals(idsAsNodes(ds.path("fields")))
                        && baseline.check.grain.equals(ids(ds.path("grain"))),
                409,
                "OUTPUT_SHAPE");
        String field = ds.at("/_trace/field").asText();
        String op = ds.at("/_trace/op").asText();
        require(
                "countRows".equals(op)
                        || baseline.check.fields.stream().anyMatch(f -> traceMetric(f, field, op)),
                422,
                "TRACE_METRIC");
        var match = DatasetReader.traceFilter(ds);
        var selected = baseline.rows.stream().filter(match).toList();
        TraceEvidence.results(selected.size());
        var total = measure(selected, field, op);
        var out = new ArrayList<Map<String, Object>>();
        String model = null;
        var roles = new LinkedHashMap<List<String>, Integer>();
        int ordinal = 0;
        long started = System.nanoTime();
        for (var input : inputs.entrySet()) {
            ordinal++;
            var source = input.getValue();
            for (int i = 0; i < source.size(); i++) {
                require(System.nanoTime() - started < 10_000_000_000L, 413, "TRACE_TIME_LIMIT");
                var reduced = new ArrayList<>(source);
                var excluded = reduced.remove(i);
                var replay =
                        transform(
                                recipe,
                                false,
                                null,
                                id -> id.equals(input.getKey()) ? reduced : inputs.get(id));
                var remaining = replay.rows.stream().filter(match).toList();
                TraceEvidence.results(remaining.size());
                var without = measure(remaining, field, op);
                if (selected.equals(remaining) && Objects.equals(total, without)) continue;
                var row = new LinkedHashMap<String, Object>();
                model = models.get(input.getKey());
                row.put("pid", identities.get(excluded));
                var identity = List.of(model, identities.get(excluded));
                row.put("_origin", roles.computeIfAbsent(identity, key -> roles.size() + 1));
                row.put("_source", ordinal);
                row.put("_row", i + 1);
                var descriptor = recipe.document.path("datasets").get(ordinal - 1);
                var keys = ids(descriptor.path("grain"));
                var labels = new ArrayList<String>();
                for (var f : descriptor.path("fields")) {
                    var key = f.path("id").asText();
                    var value = excluded.get(key);
                    if (keys.contains(key) && value != null) {
                        String text =
                                value instanceof BigDecimal n
                                        ? AnalysisConversion.decimal(n)
                                        : value.toString();
                        labels.add(f.path("label").asText() + " · " + text);
                    }
                }
                row.put("_keys", labels);
                row.put("_op", op);
                row.put("_metric", field);
                row.put("_total", AnalysisConversion.decimal(total));
                row.put("_without", AnalysisConversion.decimal(without));
                row.put(
                        "_impact",
                        total == null || without == null
                                ? null
                                : AnalysisConversion.decimal(total.subtract(without)));
                out.add(row);
            }
        }
        boolean independent =
                inputs.size() == 1
                        && recipe.joins.isEmpty()
                        && recipe.ratios.isEmpty()
                        && recipe.distincts.isEmpty()
                        && recipe.summaries.isEmpty()
                        && recipe.steps.stream()
                                .allMatch(
                                        step ->
                                                Set.of("clean", "filter", "calculate", "sort")
                                                        .contains(step.path("kind").asText()));
        var evidence = TraceEvidence.classify(independent, op, total, out);
        var proof = TraceEvidence.proof(baseline.check, identities.size(), selected.size(),
                roles.size(), out.size(), evidence, total);
        var comparison = TraceEvidence.compare(recipe.steps, selected, field, op);
        out.forEach(row -> {
            if (comparison != null) row.put("_comparison", comparison);
            row.put("_evidence", evidence.name());
            row.put("_proof", proof);
        });
        boolean unique =
                evidence != TraceEvidence.INSUFFICIENT
                        && out.size() == 1
                        && selected.size() == 1
                        && recipe.joins.isEmpty()
                        && recipe.ratios.isEmpty()
                        && recipe.distincts.isEmpty()
                        && recipe.summaries.isEmpty()
                        && recipe.steps.stream()
                                .allMatch(step -> preservesIdentity(step, identities.size()));
        if (!unique) {
            for (var row : out) {
                row.remove("pid");
                row.put("_readOnly", true);
            }
        }
        return new Trace(model, out, unique);
    }

    private static List<JsonNode> idsAsNodes(JsonNode list) {
        var nodes = new ArrayList<JsonNode>();
        list.forEach(nodes::add);
        return nodes;
    }
}

package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;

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

    public record Key(String master, String detail) {}

    public record Join(
            String dataset,
            List<Key> keys,
            boolean unique,
            boolean rejectOrphans,
            boolean fillZero) {}

    public record Recipe(JsonNode document, List<Join> joins) {}

    public record Change(
            String code, int expected, String action, Integer restore, Recipe recipe) {}

    public record Entry(
            String code,
            int revision,
            String action,
            String title,
            Integer restoredFrom,
            long author,
            Instant created) {}

    public record Quality(
            String dataset, int rows, int matched, int missing, int orphans, int duplicateKeys) {}

    public record Check(
            List<JsonNode> fields,
            List<String> grain,
            int count,
            List<Quality> quality,
            List<String> issues,
            List<Map<String, Object>> sample) {}

    private record Result(Check check, List<Map<String, Object>> rows) {}

    public record Version(Recipe recipe, String stamp) {}

    private static final String TABLE = "ab_report_dataset_revision";

    public List<Entry> list(String code) {
        return list(code, false);
    }

    public List<Entry> published() {
        return list(null, true).stream().filter(e -> !"WITHDRAW".equals(e.action())).toList();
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
    public Check preflight(Recipe recipe) {
        return evaluate(recipe).check();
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
        var keys = new HashSet<List<Object>>();
        for (var row : master)
            if (!keys.add(tuple(row, left)) && !issues.contains("MASTER_DUPLICATE"))
                issues.add("MASTER_DUPLICATE");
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
                j.dataset(), detail.size(), matched, keys.size() - matched, orphans, duplicates);
    }

    private Result evaluate(Recipe recipe) {
        validate(recipe);
        var doc = recipe.document();
        var facts =
                engine.blocks(new DatasetEngine.Trial("datasetPreview", doc, Map.of(), null, null));
        var sets = doc.path("datasets");
        var root = sets.get(0);
        var rows = new ArrayList<Map<String, Object>>();
        for (var r : facts.rows(root.path("id").asText())) rows.add(new LinkedHashMap<>(r));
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
        require(
                fields.size() <= 128 && (long) rows.size() * fields.size() <= 1000000,
                413,
                "OUTPUT_BUDGET");
        for (int i = 1; i < sets.size(); i++) {
            var ds = sets.get(i);
            var j = recipe.joins().get(i - 1);
            String id = ds.path("id").asText();
            require(id.equals(j.dataset()), 422, "JOIN_SOURCE");
            quality.add(inspect(j, rows, facts.rows(id), root, ds, issues));
            var left = j.keys().stream().map(Key::master).toList();
            var grouped = facts.groups(id, j.keys().stream().map(Key::detail).toList());
            var metrics = new ArrayList<String>();
            for (var m : doc.path("measures"))
                if (id.equals(m.path("dataset").asText())) metrics.add(m.path("id").asText());
            require(!metrics.isEmpty(), 422, "DETAIL_MEASURE");
            for (var row : rows) {
                var group = grouped.get(tuple(row, left));
                for (var metric : metrics)
                    row.put(
                            metric,
                            group == null
                                    ? (j.fillZero() ? BigDecimal.ZERO : null)
                                    : group.get(metric));
            }
        }
        return new Result(
                new Check(
                        fields,
                        ids(root.path("grain")),
                        rows.size(),
                        quality,
                        issues,
                        rows.stream().limit(20).toList()),
                rows);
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

    private static List<JsonNode> idsAsNodes(JsonNode list) {
        var nodes = new ArrayList<JsonNode>();
        list.forEach(nodes::add);
        return nodes;
    }
}

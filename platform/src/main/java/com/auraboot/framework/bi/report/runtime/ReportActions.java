package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.dataset.DatasetReader;
import com.auraboot.framework.inbox.model.InboxItem;
import com.auraboot.framework.inbox.service.InboxService;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.FieldMaskService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportActions {
    private final JdbcTemplate db;
    private final DatasetReader reader;
    private final SharedDatasets datasets;
    private final DataPermissionEngine policies;
    private final FieldMaskService masks;
    private final MetaModelService metadata;

    private void checkProjection(JsonNode source) {
        require("model".equals(source.at("/source/kind").asText()), 422, "NO_RECORD_SOURCE");
        var model = source.at("/source/modelCode").asText();
        var keys = new HashSet<String>();
        source.path("fields").forEach(f -> keys.add(f.path("id").asText()));
        keys.add("pid");
        EntryAccess.requireUnmasked(
                policies,
                masks,
                actor().tenantId(),
                actor().userId(),
                model,
                metadata.getModelFields(model),
                keys);
    }

    private final InboxService inbox;
    private final RunSecurity security;
    private final RunAnalysis analysis;

    private record Binding(FollowUp request, String original, String resolved) {}

    private String protect(String key, Binding saved) {
        var data = security.encode(saved);
        require(data.length() <= 131072, 413, "TASK_LIMIT");
        return security.protect(actor().tenantId(), bindingId(key), bindingScope(key), data);
    }

    static String scopedModel(String model, JsonNode ds) {
        if (!"shared".equals(ds.at("/source/kind").asText())) return model;
        return model + "/" + hash(List.of(ds.path("source"), ds.path("filters"),
                ds.path("_trace"), ds.path("_instance")).toString());
    }


    public record FollowUp(JsonNode dataset, int page, String pid, String action) {}

    public record Transfer(String report, String user, int expected) {}

    static String taskKey(long tenant, long env, long member, String model, String pid) {
        return "report-" + hash(List.of(tenant, env, member, model, pid).toString());
    }

    private static UUID bindingId(String key) {
        return UUID.nameUUIDFromBytes(key.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private static String bindingScope(String key) {
        return "follow/" + env(actor()) + "/" + actor().memberId() + "/" + key;
    }

    @Transactional
    public List<Map<String, Object>> follow(FollowUp input) {
        var a = actor();
        if (input.dataset() != null && input.dataset().has("_drill")) {
            require("LIST".equals(input.action()), 422, "DRILL_INPUT");
            return analysis.documents(input.dataset().path("_drill"), input.page(), reader, this::checkProjection);
        }
        boolean resume = "OPEN".equals(input.action()) || "RESOLVE".equals(input.action());
        String reference = input.pid();
        String expected = input.dataset() == null ? null : input.dataset().path("_expected").asText(null);
        Binding binding = null;
        if (resume) {
            require(
                    reference != null && reference.matches("report-[0-9a-f]{64}"),
                    404,
                    "UNKNOWN_TASK");
            var sealed =
                    db.queryForList(
                            "select card_payload->>'binding' from ab_inbox_item where tenant_id=?"
                                + " and user_id=? and source_type='report' and client_item_id=? and"
                                + " source_id=?",
                            String.class,
                            a.tenantId(),
                            a.userId(),
                            reference,
                            reference);
            require(sealed.size() == 1 && sealed.getFirst() != null, 404, "UNKNOWN_TASK");
            binding =
                    security.parse(
                            security.open(
                                    a.tenantId(),
                                    bindingId(reference),
                                    bindingScope(reference),
                                    sealed.getFirst()),
                            Binding.class);
            var saved = binding.request();
            input =
                    new FollowUp(
                            saved.dataset(),
                            1,
                            saved.pid(),
                            "OPEN".equals(input.action()) ? "LIST" : "DONE");
        }
        var ds = input.dataset();
        boolean physical = ds != null && ds.has("_instance");
        if (physical) ds = analysis.traceDataset(ds.path("_instance"));
        require(
                ds != null
                        && ds.path("fields").isArray()
                        && ds.path("fields").size() <= 128
                        && ds.path("filters").size() <= 64
                        && input.page() > 0
                        && input.page() <= 500
                        && input.action() != null
                        && Set.of("LIST", "CREATE", "DONE", "TRACEABLE").contains(input.action()),
                422,
                "ACTION_INPUT");
        require(ds.path("filters").isArray() && ds.path("source").isObject(), 422, "ACTION_INPUT");
        var base = ds;
        boolean processed = false;
        if ("shared".equals(ds.at("/source/kind").asText())) {
            var recipe = SharedDatasets.resolve(db, security, ds.path("source")).recipe();
            processed =
                    physical || recipe.document().path("datasets").size() != 1
                            || !recipe.steps().isEmpty()
                            || !recipe.joins().isEmpty()
                            || !recipe.summaries().isEmpty()
                            || !recipe.distincts().isEmpty()
                            || !recipe.ratios().isEmpty();
            base = recipe.document().at("/datasets/0");
            recipe.document().path("datasets").forEach(this::checkProjection);
        } else {
            checkProjection(ds);
        }
        require("model".equals(base.at("/source/kind").asText()), 422, "NO_RECORD_SOURCE");
        if ("TRACEABLE".equals(input.action())) return List.of();
        String model = base.at("/source/modelCode").asText();
        String pid = input.pid();
        List<Map<String, Object>> rows;
        if (processed) {
            var trace = datasets.trace(ds, reader);
            for (var row : trace.rows()) {
                if (physical || resume) {
                    row.put("_fields", ds.path("fields"));
                    row.put("_filters", ds.path("filters"));
                    row.put("_release", ds.path("source"));
                }
                if (physical) row.put("_instance", ds.path("_instance"));
            }
            boolean stale = physical && !resume && trace.unique()
                    && !ds.at("/_instance/value").asText().equals(trace.rows().getFirst().get("_total"));
            if (stale) {
                trace.rows().getFirst().remove("pid");
                trace.rows().getFirst().put("_readOnly", true);
            }
            if (!trace.unique() || stale) {
                require(!resume && "LIST".equals(input.action()), 422, "AMBIGUOUS_RECORD");
                return trace.rows().stream().skip((input.page() - 1L) * 20).limit(20).toList();
            }
            rows = input.page() == 1 ? trace.rows() : List.of();
            model = trace.model();
        } else {
            rows = reader.actionRows(ds, base, input.page(), resume ? pid : null);
        }
        final String taskModel = scopedModel(model, ds);
        if (resume)
            require(
                    taskKey(a.tenantId(), env(a), a.memberId(), taskModel, pid).equals(reference),
                    403,
                    "TASK_SCOPE");
        if (resume)
            require(
                    rows.size() == 1 && pid.equals(rows.getFirst().get("pid")),
                    403,
                    "RECORD_UNAVAILABLE");
        if (resume && processed) {
            var current = rows.getFirst();
            var value = (String) current.get("_total");
            require(value != null && binding.original() != null, 409, "TRACE_CHANGED");
            current.put("_verification", TraceEvidence.verify(binding.original(), value));
            if (binding.resolved() != null) current.put("_resolved", binding.resolved());
        }
        boolean list = "LIST".equals(input.action());
        require(
                list || rows.stream().anyMatch(row -> row.get("pid").equals(pid)),
                403,
                "RECORD_UNAVAILABLE");
        if (!list) {
            String key = taskKey(a.tenantId(), env(a), a.memberId(), taskModel, input.pid());
            db.queryForList("select pg_advisory_xact_lock(hashtextextended(?,0))", key);
            var ids =
                    db.queryForList(
                            "select id from ab_inbox_item where tenant_id=? and user_id=? and"
                                    + " client_item_id=?",
                            Long.class,
                            a.tenantId(),
                            a.userId(),
                            key);
            if ("DONE".equals(input.action())) {
                require(ids.size() == 1, 409, "MISSING_TASK");
                if (processed) {
                    require(resume, 409, "OPEN_TASK_FIRST");
                    String value = (String) rows.getFirst().get("_total");
                    require(value.equals(expected), 409, "TRACE_CHANGED");
                    if (binding.resolved() == null) {
                        String ciphertext = protect(key, new Binding(binding.request(), binding.original(), value));
                        require(db.update("update ab_inbox_item set card_payload=jsonb_set(card_payload,"
                                + " '{binding}',to_jsonb(?::text)) where id=? and tenant_id=? and user_id=?"
                                + " and status <> 'acted'", ciphertext, ids.getFirst(), a.tenantId(), a.userId()) == 1,
                                409, "TRACE_CHANGED");
                        rows.getFirst().put("_resolved", value);
                    }
                }
                inbox.markActed(ids.getFirst(), a.userId(), a.tenantId(), "RESOLVED");
            } else if (ids.isEmpty()) {
                var item = new InboxItem();
                item.setTenantId(a.tenantId());
                item.setUserId(a.userId());
                item.setClientItemId(key);
                item.setItemType("ASSIGNMENT");
                item.setSourceType("report");
                item.setSourceId(key);
                item.setTitle("Report follow-up · " + key.substring(7, 15));
                var saved = new Binding(input, processed ? (String) rows.getFirst().get("_total") : null, null);
                item.setCardPayload(security.encode(Map.of("binding", protect(key, saved))));
                item.setDeepLink("/home?workspace=analysis&follow=" + key + "#explore");
                inbox.createItem(item);
            }
        }
        var keys =
                rows.stream()
                        .map(
                                row ->
                                        taskKey(
                                                a.tenantId(),
                                                env(a),
                                                a.memberId(),
                                                taskModel,
                                                row.get("pid").toString()))
                        .toList();
        var statuses = new HashMap<String, String>();
        db.queryForList(
                        """
                select client_item_id,status from ab_inbox_item where tenant_id=? and user_id=?
                and client_item_id=any(string_to_array(?,','))
                """,
                        a.tenantId(),
                        a.userId(),
                        String.join(",", keys))
                .forEach(
                        r ->
                                statuses.put(
                                        r.get("client_item_id").toString(),
                                        r.get("status").toString()));
        for (int i = 0; i < rows.size(); i++) {
            if (!Boolean.TRUE.equals(rows.get(i).get("_readOnly"))) rows.get(i).put("_model", model);
            rows.get(i).put("_followUp", statuses.getOrDefault(keys.get(i), "none"));
            rows.get(i).put("_reference", keys.get(i).substring(7, 15));
            if (statuses.containsKey(keys.get(i))) rows.get(i).put("_task", keys.get(i));
            if (resume) rows.get(i).put("_fields", ds.path("fields"));
        }
        return rows;
    }

    @Transactional
    public boolean transfer(Transfer input) {
        var a = actor();
        require(
                input.user() != null && !input.user().isBlank() && !input.user().contains(","),
                422,
                "STEWARD");
        ReportDirectory.validateSubjects(db, "user", input.user());
        var ids =
                db.queryForList(
                        "select id from ab_report where tenant_id=? and pid=? and not deleted_flag"
                                + " for update",
                        Long.class,
                        a.tenantId(),
                        input.report());
        require(ids.size() == 1, 404, "UNKNOWN_REPORT");
        int updated =
                db.update(
                        """
                insert into ab_report_directory_event(tenant_id,env_id,member_id,action,report_pid,detail)
                select ?,?,?,'STEWARD',?,jsonb_build_object('user',?::text,'version',?::int)
                where (select count(*) from ab_report_directory_event where tenant_id=? and env_id=?
                    and report_pid=? and action='STEWARD')=?
                """,
                        a.tenantId(),
                        env(a),
                        a.memberId(),
                        input.report(),
                        input.user().strip(),
                        input.expected() + 1,
                        a.tenantId(),
                        env(a),
                        input.report(),
                        input.expected());
        require(updated == 1, 409, "STALE_STEWARD");
        // Only a pointer. The impact list is rebuilt using the recipient's current access.
        var key =
                "steward-"
                        + hash(
                                List.of(a.tenantId(), env(a), input.report(), input.expected())
                                        .toString());
        var item = new InboxItem();
        item.setTenantId(a.tenantId());
        item.setUserId(
                db.queryForObject(
                        "select id from ab_user where pid=? and not deleted_flag",
                        Long.class,
                        input.user().strip()));
        item.setClientItemId(key);
        item.setItemType("ASSIGNMENT");
        item.setSourceType("report");
        item.setSourceId(key);
        item.setTitle("报表责任转交 · Report handover · " + key.substring(8, 16));
        item.setDeepLink("/home?workspace=analysis&steward=mine#manage");
        inbox.createItem(item);
        return true;
    }

    private final ReportPublications publications;

    public record Responsibility(String pid, String title, int revision, boolean changed) {}

    // Return only published titles visible to this reader. Never expose draft fields,
    // stakeholder identities or dependencies through the assignment notice.
    public record ResponsibilityPage(List<Responsibility> items, String next, boolean assigned) {}

    @Transactional(
            readOnly = true,
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ResponsibilityPage responsibilities(String cursor, String query, int size) {
        CatalogCursor.validate(size, query, cursor);
        var stamp = CatalogCursor.stamp("mine", query, publications.catalogVersion(false));
        var after = CatalogCursor.read(security, cursor, stamp).key();
        var items = new ArrayList<Responsibility>();
        var places = ReportDirectory.load(db, null);
        var needle = query.strip().toLowerCase(Locale.ROOT);
        String next = null;
        int bytes = 128;
        boolean assigned = false;
        while (true) {
            var rows = assets(after, "", "mine", 64);
            if (!rows.isEmpty()) assigned = true;
            var visible =
                    publications.visibleBatch(
                            rows.stream().map(r -> (String) r.get("pid")).toList(), places);
            for (var row : rows) {
                after = (String) row.get("pid");
                var r = visible.get(after);
                if (r == null || !r.title().toLowerCase(Locale.ROOT).contains(needle)) continue;
                var item =
                        new Responsibility(
                                r.pid(), r.title(), r.revision(), row.get("impact") != null);
                int length = CatalogCursor.bytes(security, item);
                if (items.size() == size || bytes + length > 60000) {
                    require(!items.isEmpty(), 422, "CATALOG_ITEM_SIZE");
                    return new ResponsibilityPage(items, next, true);
                }
                bytes += length;
                items.add(item);
                next = new CatalogCursor(stamp, "", after).token(security);
            }
            if (rows.size() < 64) return new ResponsibilityPage(items, null, assigned);
        }
    }

    static void checkPage(String cursor, String query, String scope) {
        require(
                cursor.length() <= 128
                        && query.length() <= 256
                        && Set.of("", "idle", "mine", "impact").contains(scope),
                400,
                "ASSET_FILTER");
    }

    public List<Map<String, Object>> assets(String cursor, String query, String scope) {
        checkPage(cursor, query, scope);
        var rows = assets(cursor, query.strip(), scope, 51);
        if (rows.size() > 50) {
            rows.remove(50);
            rows.get(49).put("next", rows.get(49).get("pid"));
        }
        return rows;
    }

    // The immutable PID is the seek key even when ownership or recency changes.
    // Resolve each shared version once per statement. Never reuse results across grants.
    private List<Map<String, Object>> assets(String cursor, String query, String scope, int limit) {
        var a = actor();
        return db.queryForList(
                """
                with live as materialized (
                  select distinct on (code) code,action,revision
                  from ab_report_dataset_revision
                  where tenant_id=? and env_id=? and action<>'DRAFT'
                  order by code,revision desc
                ), owners as (
                  select distinct on (report_pid) report_pid,detail from ab_report_directory_event
                  where tenant_id=? and env_id=? and action='STEWARD'
                  order by report_pid,(detail->>'version')::int desc
                ), visits as (
                  select report_pid,max(last_seen) seen from ab_report_personal
                  where tenant_id=? and env_id=? group by report_pid
                ), refs as (
                  select report_pid,
                    jsonb_agg(jsonb_build_array(source_code,source_version)
                      order by jsonb_build_array(source_code,source_version)) actual,
                    string_agg(distinct source_code,', ' order by source_code)
                      filter(where live.revision is null or live.action='WITHDRAW'
                           or live.revision::text<>source_version) impact
                  from ab_report_source_ref f left join live on live.code=f.source_code
                  where f.tenant_id=? group by report_pid
                ), candidates as (
                  select r.pid,r.title,r.version,
                   case when r.expected_refs<>coalesce(f.actual,'[]'::jsonb) then '?'
                        else f.impact end impact,coalesce(u.id=?,false) as mine,
                   coalesce(u.nick_name,u.user_name) as steward,
                   coalesce((s.detail->>'version')::int,0) as decision,v.seen,
                   coalesce(v.seen,r.created_at)<now()-interval '90 days' as idle
                  from ab_report r
                  left join owners s on s.report_pid=r.pid
                  left join ab_user u on u.pid=s.detail->>'user' and not u.deleted_flag
                  left join visits v on v.report_pid=r.pid
                  left join refs f on f.report_pid=r.pid
                  where r.tenant_id=? and not r.deleted_flag and r.pid>?
                  and (?='' or strpos(lower(r.title),lower(?))>0 or r.pid=?)
                  and (not ? or u.id=?)
                  and (not ? or coalesce(v.seen,r.created_at)<now()-interval '90 days')
                )
                select * from candidates where not ? or impact is not null order by pid limit ?
                """,
                a.tenantId(),
                env(a),
                a.tenantId(),
                env(a),
                a.tenantId(),
                env(a),
                a.tenantId(),
                a.userId(),
                a.tenantId(),
                cursor,
                query,
                query,
                query,
                scope.equals("mine"),
                a.userId(),
                scope.equals("idle"),
                scope.equals("impact"),
                limit);
    }
}

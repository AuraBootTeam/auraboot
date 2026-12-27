package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.*;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class RunSecurity {
    private final JdbcTemplate db;
    boolean mayInspectDefinition() {
        return permissions.hasPermission(actor().userId(), REPORT_DEFINITION_MANAGE);
    }

    private final UserPermissionService permissions;
    private final FieldEncryptionService encryption;
    private final ObjectMapper json;

    String encode(Object value) {
        try {
            return json.writer()
                    .with(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
                    .writeValueAsString(value);
        } catch (Exception e) {
            throw new Problem(422, "ENCODING");
        }
    }

    String protect(long tenant, UUID id, String part, String data) {
        require(data.length() <= 32000000, 413, "SIZE_LIMIT");
        String value = encryption.encrypt(tenant + "/" + id + "/" + part + "\n" + data);
        require(encryption.isEncrypted(value), 503, "ENCRYPTION_REQUIRED");
        return value;
    }

    String open(long tenant, UUID id, String part, String body) {
        require(body != null && encryption.isEncrypted(body), 410, "UNAVAILABLE");
        String prefix = tenant + "/" + id + "/" + part + "\n";
        String plain = encryption.decrypt(body);
        require(plain != null && plain.startsWith(prefix), 410, "INTEGRITY");
        return plain.substring(prefix.length());
    }

    <T> T parse(String body, Class<T> type) {
        try {
            if (type == EntryRows.Body.class)
                return json.readerFor(type)
                        .with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
                        .readValue(body);
            return json.readValue(body, type);
        } catch (Exception e) {
            throw new Problem(410, "CHECKPOINT_INVALID");
        }
    }

    // Capture grants and policy revisions, never business facts. Narrow role queries to the
    // effective member.
    // Hash the ordered, complete grant rows on the server. Avoid building and transporting a
    // second JSONB tree for hundreds of grants. No shared or cross-request decision cache.
    static final String POLICY =
            """
WITH principal AS (
SELECT m.tenant_id t,m.id m,m.user_id u,m.employee_id,m.permissions,m.updated_at,u.security_version
FROM ab_tenant_member m JOIN ab_user u ON u.id=m.user_id JOIN ab_tenant t ON t.id=m.tenant_id
WHERE m.tenant_id=? AND m.id=? AND u.id=? AND NOT m.deleted_flag AND NOT u.deleted_flag
AND NOT t.deleted_flag AND t.status='active' AND m.status='active'
AND u.is_enabled AND u.is_account_non_expired AND u.is_account_non_locked
), roles AS (
SELECT r.id,r.updated_at,r.status,r.scope_type,r.scope_content,a.updated_at assigned
FROM principal p JOIN ab_user_role a ON a.tenant_id=p.t AND a.member_id=p.m
JOIN ab_role r ON r.id=a.role_id AND r.tenant_id=p.t
WHERE NOT a.deleted_flag AND NOT r.deleted_flag AND a.status='active' AND r.status='active'
AND (a.effective_date IS NULL OR a.effective_date<=current_date)
AND (a.expiry_date IS NULL OR a.expiry_date>=current_date)
)
SELECT jsonb_build_array(p,
(SELECT jsonb_agg(r ORDER BY r.id) FROM roles r),
(SELECT encode(sha256(convert_to(json_agg(g ORDER BY g.id)::text,'UTF8')),'hex') FROM ab_role_permission g JOIN roles r ON g.role_id=r.id WHERE g.tenant_id=p.t AND NOT g.deleted_flag
AND (g.effective_date IS NULL OR g.effective_date<=current_date) AND (g.expiry_date IS NULL OR g.expiry_date>=current_date)),
(SELECT jsonb_agg(s ORDER BY s.id) FROM ab_role_data_scope s JOIN roles r ON s.role_id=r.id WHERE s.tenant_id=p.t),
(SELECT jsonb_agg(s ORDER BY s.id) FROM ab_team_member s WHERE s.tenant_id=p.t AND s.user_id=p.u),
(SELECT jsonb_agg(f ORDER BY f.id) FROM ab_field_mask_config f WHERE f.tenant_id=p.t),
(SELECT jsonb_agg(d ORDER BY d.id) FROM ab_data_permission_policy d WHERE d.tenant_id=p.t),
(SELECT jsonb_agg(b ORDER BY b.id) FROM ab_data_permission_role_binding b WHERE b.tenant_id=p.t)
)::text FROM principal p
""";

    boolean readerPermission(long user, long member, boolean export) {
        return permissions.hasPermission(actor().tenantId(), user, member,
                export ? REPORT_EXPORT_EXECUTE : REPORT_DEFINITION_VIEW);
    }

    String scope(Command cmd, boolean export, boolean subscription) {
        String pid = cmd.pid();
        var a = actor();
        var user = a.userId();
        require(
                permissions.hasPermission(user, REPORT_DEFINITION_VIEW)
                        && (cmd.publication() != null
                                || permissions.hasPermission(user, REPORT_DEFINITION_MANAGE))
                        && (!export || permissions.hasPermission(user, REPORT_EXPORT_EXECUTE))
                        && (!subscription
                                || permissions.hasPermission(user, REPORT_SCHEDULE_MANAGE)),
                403,
                "DENIED");
        var rows = db.queryForList(POLICY, String.class, a.tenantId(), a.memberId(), user);
        require(rows.size() == 1, 403, "MEMBERSHIP");
        require(
                Boolean.TRUE.equals(
                        db.queryForObject(
                                "select exists(select 1 from ab_report where tenant_id=? and pid=?"
                                        + " and not deleted_flag and status in"
                                        + " ('draft','published','active'))",
                                Boolean.class,
                                a.tenantId(),
                                pid)),
                404,
                "REPORT_UNAVAILABLE");
        String directory = "";
        if (cmd.publication() != null) {
            var access =
                    (ReportDirectory.Access)
                            ReportPublications.resolve(db, cmd, false).get("directory");
            require(
                    (!export || access.place().export())
                            && (!subscription || access.place().schedule()),
                    403,
                    "DIRECTORY_DENIED");
            directory = access.stamp();
        }
        var context = a.sessionContext();
        return hash(
                rows.getFirst()
                        + directory
                        + "/"
                        + env(a)
                        + "/"
                        + pid
                        + "/"
                        + (context == null
                                ? ""
                                : Arrays.asList(
                                        context.applicationId(),
                                        context.executionScope(),
                                        context.actorPartyId(),
                                        context.partyMembershipId())));
    }

    // Pin only the source catalog used by this revision. A later report edit must not
    // rebind the old checkpoint to a different catalog or invalidate unrelated runs.
    private static final String SOURCES =
            """
with refs as (select ?::bigint t,?::jsonb codes)
select jsonb_build_array(
 (select jsonb_agg(q order by q.id) from ab_named_query q where q.tenant_id=t and jsonb_exists(codes->'query',q.code)),
 (select jsonb_agg(f order by f.id) from ab_named_query_field f where f.tenant_id=t and jsonb_exists(codes->'query',f.query_code)),
 (select jsonb_agg(jsonb_build_array(m.id,m.status,m.version,m.row_version,m.deleted_flag) order by m.id)
    from ab_meta_model m where m.tenant_id=t and jsonb_exists(codes->'model',m.code)),
 (select jsonb_agg(jsonb_build_array(m.id,m.status,m.yaml_sha,m.version,m.deleted_flag) order by m.id)
    from ab_semantic_model m where m.tenant_id=t and jsonb_exists(codes->'semantic',m.code)),
 (select jsonb_agg(g order by g.id) from ab_semantic_metric g join ab_semantic_model m on g.semantic_model_pid=m.pid and m.tenant_id=t
    where g.tenant_id=t and jsonb_exists(codes->'semantic',m.code)),
 (select jsonb_agg(jsonb_build_array(c.pid,c.status,c.deleted_flag,c.version) order by c.id)
    from ab_report c where c.tenant_id=t and jsonb_exists(codes->'child',c.code))
)::text from refs
""";

    Envelope capture(Command cmd, String format) {
        var a = actor();
        var release = cmd.publication() == null ? null : ReportPublications.resolve(db, cmd, true);
        var docs =
                release != null
                        ? List.of((String) release.get("body"))
                        : db.queryForList(
                                "select dsl::text from ab_report where tenant_id=? and pid=? and"
                                        + " version=? and not deleted_flag",
                                String.class,
                                a.tenantId(),
                                cmd.pid(),
                                cmd.revision());
        require(docs.size() == 1, 409, "REVISION_CHANGED");
        var doc = parse(docs.getFirst(), JsonNode.class);
        if (!format.equals("view"))
            require(
                    java.util.stream.StreamSupport.stream(
                                    doc.at("/policy/formats").spliterator(), false)
                            .anyMatch(f -> format.equals(f.asText())),
                    403,
                    "FORMAT_DISABLED");
        var codes = references(doc);
        var stamp = sourceStamp(a.tenantId(), codes);
        require(
                release == null || stamp.equals(release.get("source_stamp")),
                409,
                "DEPENDENCY_CHANGED");
        return new Envelope(a, cmd, format, codes, stamp);
    }

    Map<String, List<String>> references(JsonNode doc) {
        Map<String, List<String>> codes = new TreeMap<>();
        for (var ds : doc.path("datasets")) {
            var src = ds.path("source");
            String kind = src.path("kind").asText();
            switch (kind) {
                case "analysis" -> {
                    var query = src.path("query");
                    codes.computeIfAbsent("model", k -> new ArrayList<>())
                            .add(query.path("modelCode").asText());
                    if (query.has("semanticModelCode"))
                        codes.computeIfAbsent("semantic", k -> new ArrayList<>())
                                .add(query.path("semanticModelCode").asText());
                }
                case "shared" -> {
                    var v = SharedDatasets.resolve(db, this, src);
                    references(v.recipe().document())
                            .forEach(
                                    (key, values) ->
                                            codes.computeIfAbsent(key, k -> new ArrayList<>())
                                                    .addAll(values));
                    codes.computeIfAbsent("shared", k -> new ArrayList<>())
                            .add(
                                    env(actor())
                                            + "/"
                                            + src.path("code").asText()
                                            + "/"
                                            + src.path("version").asInt());
                }
                case "namedQuery", "dataset" ->
                        codes.computeIfAbsent("query", k -> new ArrayList<>())
                                .add(
                                        src.path(kind.equals("dataset") ? "code" : "queryCode")
                                                .asText());
                case "model", "semantic" ->
                        codes.computeIfAbsent(kind, k -> new ArrayList<>())
                                .add(src.path("modelCode").asText());
                default -> throw new Problem(422, "SOURCE");
            }
        }
        for (var cell :
                com.auraboot.framework.bi.report.compiler.WorkbookGrid.flatten(doc)
                        .at("/layout/cells"))
            if (cell.at("/content/kind").asText().equals("subreport"))
                codes.computeIfAbsent("child", k -> new ArrayList<>())
                        .add(cell.at("/content/reportCode").asText());
        var refs = codes.get("child");
        if (refs != null) {
            var seen = new HashSet<String>();
            for (int i = 0; i < refs.size(); i++) {
                String code = refs.get(i);
                if (!seen.add(code)) continue;
                require(seen.size() <= 128, 422, "CHILD_LIMIT");
                var docs =
                        db.queryForList(
                                "select dsl::text from ab_report where tenant_id=? and code=? and"
                                        + " not deleted_flag",
                                String.class,
                                actor().tenantId(),
                                code);
                require(docs.size() == 1, 409, "CHILD_REVISION");
                for (var nested :
                        com.auraboot.framework.bi.report.compiler.WorkbookGrid.flatten(
                                        parse(docs.getFirst(), JsonNode.class))
                                .at("/layout/cells"))
                    if (nested.at("/content/kind").asText().equals("subreport"))
                        refs.add(nested.at("/content/reportCode").asText());
            }
        }
        return codes;
    }

    String sourceStamp(long tenant, Map<String, List<String>> codes) {
        require(codes != null, 410, "SOURCE_BINDING");
        String state = db.queryForObject(SOURCES, String.class, tenant, encode(codes));
        for (String ref : codes.getOrDefault("shared", List.of())) {
            String[] parts = ref.split("/");
            state +=
                    ref
                            + db.queryForObject(
                                    "select count(*) from ab_report_dataset_revision where"
                                        + " tenant_id=? and env_id=? and code=? and revision>? and"
                                        + " action='WITHDRAW'",
                                    Long.class,
                                    tenant,
                                    Long.parseLong(parts[0]),
                                    parts[1],
                                    Integer.parseInt(parts[2]));
        }
        return hash(state);
    }
}

package com.auraboot.framework.agent.provider;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.NamedQueryTestRequest;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.LinkedHashSet;
import java.util.Map;
import java.util.List;
import java.util.Set;

/** Use the published timeline's polymorphic membership only. Re-read actual rows under model permissions. */
@Service
@RequiredArgsConstructor
class PageTimelineSource {
    private final DynamicDataMapper mapper;
    private final NamedQueryService queries;
    private final UserPermissionService permissions;

    record Source(String model, String query) {}

    Source find(Long tenant, String model, String label) {
        var matches = bindings(tenant, model).stream().filter(row -> label.equals(row.get("caption"))).toList();
        if (matches.size() != 1) return null;
        var row = matches.get(0);
        return new Source((String) row.get("model_code"), (String) row.get("query_code"));
    }

    List<String> captions(Long tenant, String model) {
        var bindings = bindings(tenant, model);
        return bindings.stream().filter(row -> permissions.hasPermission(MetaContext.getCurrentUserId(),
                        "model." + row.get("model_code") + ".read"))
                .map(row -> (String) row.get("caption")).filter(label -> label != null && !label.isBlank())
                .distinct().toList();
    }

    private List<Map<String, Object>> bindings(Long tenant, String model) {
        Long user = MetaContext.getCurrentUserId();
        if (!permissions.hasPermission(user, MetaPermission.QUERY_READ)
                && !permissions.hasPermission(user, MetaPermission.DATASOURCE_READ)) return List.of();
        var matches = mapper.selectByQuery("""
                SELECT DISTINCT t.caption, q.code AS query_code, m.code AS model_code
                FROM (
                    SELECT block->'title'->>'zh-CN' AS caption, block->'subTable'->'dataSource'->'params' AS args, block->'businessRecordMapping' AS mapping
                    FROM ab_page_schema p CROSS JOIN LATERAL
                        jsonb_path_query(p.blocks, '$.** ? (@.blockType == "activity-timeline")') AS block
                    WHERE p.tenant_id=#{params.tenant} AND p.model_code=#{params.model} AND p.kind='detail'
                      AND p.is_current AND p.status='published' AND NOT p.deleted_flag
                ) t JOIN ab_named_query q ON t.args->>'datasourceId'=concat('nq:',q.code)
                JOIN ab_meta_model m ON m.tenant_id=q.tenant_id
                    AND m.extension->'extension'->>'titleField'=t.mapping->>'subject'
                WHERE q.tenant_id=#{params.tenant} AND q.status='published' AND q.connector_pid IS NULL
                  AND q.connector_endpoint_code IS NULL AND q.from_sql IS NOT NULL
                  AND m.is_current AND m.status='published' AND NOT m.deleted_flag
                  AND t.mapping->>'pid'='pid' AND t.args->>'objectId'=concat('$','{recordPid}')
                LIMIT 9
                """, Map.of("tenant", tenant, "model", model));
        return matches.size() > 8 ? List.of() : matches;
    }

    Set<String> ids(Source source, String anchor) {
        return ids(source, anchor, 20, false);
    }

    Set<String> completeIds(Source source, String anchor) {
        return ids(source, anchor, 100, true);
    }

    private Set<String> ids(Source source, String anchor, int size, boolean exact) {
        var request = new NamedQueryTestRequest();
        request.setParameters(Map.of("objectId", anchor));
        request.setSize(size);
        request.setTimeoutSeconds(5);
        var result = queries.executeQuery(source.query(), request);
        if (result == null || result.getRecords() == null || result.getRecords().size() > size
                || exact && (result.getTotal() == null || result.getTotal() != result.getRecords().size())) {
            throw RelatedRecordQuery.unavailable();
        }
        Set<String> ids = new LinkedHashSet<>();
        for (var row : result.getRecords()) {
            if (!(row.get("pid") instanceof String id) || !id.matches("[0-9A-HJKMNP-TV-Z]{26}")) {
                throw RelatedRecordQuery.unavailable();
            }
            ids.add(id);
        }
        return ids;
    }
}

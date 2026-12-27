package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.constant.SystemFieldConstants;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** System scheduler runs without a request context. Bind every source and output to one tenant. */
@Component
@RequiredArgsConstructor
@Slf4j
public class FieldUsageRefresh {
    private final JdbcTemplate jdbc;

    // Preserve the single-field path's LIKE semantics (including underscores)
    // and distinct query codes. Materialize each page's JSON text once.
    static final String REFRESH = """
        WITH fields AS MATERIALIZED (
          SELECT id, code, tenant_id FROM ab_meta_field
          WHERE tenant_id=? AND is_current AND NOT deleted_flag
        ), models AS (
          SELECT field_id, count(*) AS n FROM ab_meta_model_field_binding
          WHERE tenant_id=? GROUP BY field_id
        ), queries AS (
          SELECT field_code, count(DISTINCT query_code) AS n FROM ab_named_query_field
          WHERE tenant_id=? GROUP BY field_code
        ), pages AS MATERIALIZED (
          SELECT blocks::text AS body FROM ab_page_schema
          WHERE tenant_id=? AND is_current AND NOT deleted_flag
        ), refs AS (
          SELECT f.id, count(*) AS n FROM fields f JOIN pages p
            ON p.body LIKE concat('%', f.code, '%') GROUP BY f.id
        ), counts AS (
          SELECT f.*, coalesce(m.n,0) AS models, coalesce(p.n,0) AS pages, coalesce(q.n,0) AS queries
          FROM fields f LEFT JOIN models m ON m.field_id=f.id
          LEFT JOIN refs p ON p.id=f.id LEFT JOIN queries q ON q.field_code=f.code
        )
        INSERT INTO ab_field_usage_cache (tenant_id, field_id, model_count, page_count, query_count,
          total_references, is_core_field, last_used_at, usage_frequency, updated_at)
        SELECT tenant_id, id, models, pages, queries, models+pages+queries,
          code=ANY(string_to_array(?, ',')), CASE WHEN models+pages+queries>0 THEN now() END,
          least(100,models+pages+queries), now() FROM counts ORDER BY id
        ON CONFLICT (tenant_id,field_id) DO UPDATE SET
          model_count=excluded.model_count,page_count=excluded.page_count,
          query_count=excluded.query_count,total_references=excluded.total_references,
          is_core_field=excluded.is_core_field,last_used_at=excluded.last_used_at,
          usage_frequency=excluded.usage_frequency,updated_at=excluded.updated_at
        """;

    int refreshTenant(long tenant) {
        var codes = Stream.concat(SystemFieldConstants.VALIDATION_SYSTEM.stream(),
                SystemFieldConstants.SOFT_DELETE_MARKERS.stream()).sorted().toList();
        return jdbc.update(REFRESH, tenant, tenant, tenant, tenant, String.join(",", codes));
    }

    public void refreshActiveTenants() {
        var tenants = jdbc.queryForList(
                "SELECT id FROM ab_tenant WHERE status='active' AND NOT deleted_flag ORDER BY id", Long.class);
        int failures = 0;
        for (long tenant : tenants) {
            try {
                log.info("Refreshed {} field usage records for tenant {}", refreshTenant(tenant), tenant);
            } catch (RuntimeException ex) {
                failures++;
                log.error("Field usage refresh failed for tenant {}", tenant, ex);
            }
        }
        if (failures > 0) throw new IllegalStateException("Field usage refresh failed for " + failures + " tenants");
    }
}

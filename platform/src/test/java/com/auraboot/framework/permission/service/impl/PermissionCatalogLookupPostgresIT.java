package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.permission.mapper.PermissionMapper;
import org.apache.ibatis.annotations.Select;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import java.sql.Connection;
import java.sql.DriverManager;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** Real PostgreSQL proof of the bounded queries, including shadowed and malformed definitions. */
@EnabledIfEnvironmentVariable(named = "CRAWLER_REAL_POSTGRES_URL", matches = ".+")
class PermissionCatalogLookupPostgresIT {
    @Test
    void boundedQueriesPreserveTenantDeletionAndNewestCodeResolution() throws Exception {
        try (Connection connection = DriverManager.getConnection(System.getenv("CRAWLER_REAL_POSTGRES_URL"),
                System.getenv().getOrDefault("CRAWLER_REAL_POSTGRES_USER", "postgres"),
                System.getenv().getOrDefault("CRAWLER_REAL_POSTGRES_PASSWORD", ""))) {
            connection.setAutoCommit(false);
            try (var statement = connection.createStatement()) {
                statement.execute("CREATE TEMP TABLE ab_permission (id bigint, tenant_id bigint, code text, deleted_flag boolean, created_at timestamp, extension jsonb) ON COMMIT DROP");
                statement.execute("""
                    INSERT INTO ab_permission VALUES
                    (1,100,'domain.read',false,'2026-01-01','{"domainModels":{"record":["read"]}}'),
                    (2,200,'domain.read',false,'2026-02-01','{"domainModels":{"foreign":["read"]}}'),
                    (3,100,'domain.read',true,'2026-03-01','{"domainModels":{"deleted":["read"]}}'),
                    (4,100,'shadow.read',false,'2026-01-01','{"domainModels":{"record":["read"]}}'),
                    (5,100,'SHADOW.READ',false,'2026-02-01','{}'),
                    (6,100,'malformed.read',null,'2026-01-01','{"domainModels":null}'),
                    (7,100,'ordinary.read',false,'2026-01-01','{}'),
                    (8,100,'archived.read',null,'2026-01-01','{"domainModels":{"record":["read"]}}')
                    """);
                statement.execute("""
                    INSERT INTO ab_permission VALUES
                    (9,100,'DOMAIN.READ',false,'2025-12-01','{"domainModels":{}}'),
                    (10,200,'SHADOW.READ',false,'2026-03-01','{}')
                    """);
                statement.execute("""
                    INSERT INTO ab_permission
                    SELECT n,100,'ordinary.' || n,false,'2026-01-01','{}'::jsonb
                    FROM generate_series(11,5010) AS n
                    """);
                try (var migration = getClass().getResourceAsStream(
                        "/db/migration/core/V20261111161500__index_resolvable_permission_code.sql")) {
                    if (migration == null) throw new IllegalStateException("Permission lookup migration is missing");
                    statement.execute(new String(migration.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
                }
                assertThat(ids(connection, "findResolvableDomainDefinitions", 100L, null))
                        .containsExactlyInAnyOrder(1L, 6L, 8L);
                assertThat(ids(connection, "findResolvableDomainDefinitions", 200L, null)).containsExactly(2L);
                assertThat(ids(connection, "findByTenantIdAndCode", 100L, "DOMAIN.READ")).containsExactly(1L);
                assertThat(ids(connection, "findByTenantIdAndCode", 100L, "shadow.read")).containsExactly(5L);
                assertThat(ids(connection, "findByTenantIdAndCode", 100L, "missing")).isEmpty();
                assertThat(aliasIds(connection, 100L)).containsExactlyInAnyOrder(1L, 5L);
                assertThat(aliasIds(connection, 200L)).containsExactlyInAnyOrder(2L, 10L);
                assertThat(batchIds(connection, 100L, "findDomainsAndAliases")).containsExactlyInAnyOrder(1L, 5L, 6L, 8L);
                assertThat(batchIds(connection, 200L, "findDomainsAndAliases")).containsExactlyInAnyOrder(2L, 10L);
                statement.execute("UPDATE pg_temp.ab_permission SET deleted_flag=true WHERE id=5");
                assertThat(batchIds(connection, 100L, "findDomainsAndAliases")).containsExactlyInAnyOrder(1L, 4L, 6L, 8L);
            } finally {
                connection.rollback();
            }
        }
    }

    private List<Long> aliasIds(Connection connection, long tenant) throws Exception {
        return batchIds(connection, tenant, "findLatestByCodes");
    }

    private List<Long> batchIds(Connection connection, long tenant, String method) throws Exception {
        String script = String.join("\n", PermissionMapper.class.getMethod(method, Long.class, List.class)
                .getAnnotation(Select.class).value());
        var codes = List.of("DOMAIN.READ", "shadow.read", "missing");
        var configuration = new org.apache.ibatis.session.Configuration();
        var sql = new org.apache.ibatis.scripting.xmltags.XMLLanguageDriver()
                .createSqlSource(configuration, script, java.util.Map.class)
                .getBoundSql(java.util.Map.of("tenantId", tenant, "codes", codes));
        try (var statement = connection.prepareStatement(sql.getSql())) {
            int index = 1;
            for (var parameter : sql.getParameterMappings()) {
                String name = parameter.getProperty();
                if ("tenantId".equals(name)) statement.setLong(index++, tenant);
                else statement.setObject(index++, sql.getAdditionalParameter(name));
            }
            try (var rows = statement.executeQuery()) {
                List<Long> ids = new ArrayList<>();
                while (rows.next()) ids.add(rows.getLong("id"));
                return ids;
            }
        }
    }

    private List<Long> ids(Connection connection, String method, Long tenant, String code) throws Exception {
        Class<?>[] types = code == null ? new Class<?>[]{Long.class} : new Class<?>[]{Long.class, String.class};
        String sql = String.join("\n", PermissionMapper.class.getMethod(method, types).getAnnotation(Select.class).value())
                .replace("#{tenantId}", "?").replace("#{code}", "?");
        try (var statement = connection.prepareStatement(sql)) {
            int tenantBindings = sql.length() - sql.replace("?", "").length() - (code == null ? 0 : 1);
            for (int parameter = 1; parameter <= tenantBindings; parameter++) statement.setLong(parameter, tenant);
            if (code != null) statement.setString(tenantBindings + 1, code);
            try (var rows = statement.executeQuery()) {
                List<Long> ids = new ArrayList<>();
                while (rows.next()) ids.add(rows.getLong("id"));
                return ids;
            }
        }
    }
}

package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.permission.mapper.RoleDataScopeMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** Exercise the real result mapping and the session cache across JDBC edits. */
@EnabledIfEnvironmentVariable(named = "CRAWLER_REAL_POSTGRES_URL", matches = ".+")
class GrantScopePostgresIT {
    @Test
    void writableSessionSeesOnlyCurrentOwnerAndTenantOverrides() throws Exception {
        var db = new DriverManagerDataSource(System.getenv("CRAWLER_REAL_POSTGRES_URL"),
                System.getenv().getOrDefault("CRAWLER_REAL_POSTGRES_USER", "postgres"),
                System.getenv().getOrDefault("CRAWLER_REAL_POSTGRES_PASSWORD", ""));
        var config = new MybatisConfiguration(new Environment("scope", new JdbcTransactionFactory(), db));
        config.addMapper(RoleDataScopeMapper.class);
        try (var session = new SqlSessionFactoryBuilder().build(config).openSession(false);
             var sql = session.getConnection().createStatement()) {
            sql.execute("""
                    CREATE TEMP TABLE ab_role (id bigint, tenant_id bigint, status text, deleted_flag boolean,
                        default_data_scope_type text) ON COMMIT DROP;
                    CREATE TEMP TABLE ab_user_role (tenant_id bigint, role_id bigint, member_id bigint,
                        status text, deleted_flag boolean, effective_date date, expiry_date date) ON COMMIT DROP;
                    CREATE TEMP TABLE ab_tenant_member (id bigint, tenant_id bigint, user_id bigint,
                        status text, deleted_flag boolean) ON COMMIT DROP;
                    CREATE TEMP TABLE ab_user (id bigint, is_enabled boolean, deleted_flag boolean) ON COMMIT DROP;
                    CREATE TEMP TABLE ab_role_data_scope (id bigint, tenant_id bigint, role_id bigint,
                        resource_code text, action_code text, scope_type text, scope_config jsonb) ON COMMIT DROP;
                    INSERT INTO ab_role VALUES (7,NULL,'active',false,'self');
                    INSERT INTO ab_user_role VALUES (100,7,5,'active',false,NULL,NULL);
                    INSERT INTO ab_tenant_member VALUES (5,100,1,'active',false);
                    INSERT INTO ab_user VALUES (1,true,false);
                    INSERT INTO ab_role_data_scope VALUES (1,200,7,'stock','read','all',NULL);
                    """);
            var mapper = session.getMapper(RoleDataScopeMapper.class);
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 5L, 7L)).singleElement().satisfies(row -> {
                assertThat(row.getOwnerId()).isEqualTo(7L);
                assertThat(row.getOwnerDefaultScope()).isEqualTo("self");
                assertThat(row.getId()).isNull();
            });
            assertThat(mapper.findHumanGrantScopes(200L, 1L, 5L, 7L)).isEmpty();
            assertThat(mapper.findHumanGrantScopes(100L, 2L, 5L, 7L)).isEmpty();
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 6L, 7L)).isEmpty();
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 5L, 8L)).isEmpty();
            sql.execute("INSERT INTO ab_role_data_scope VALUES (2,100,7,'stock','read','none','{\"limit\":1}')");
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 5L, 7L)).singleElement().satisfies(row -> {
                assertThat(row.getId()).isEqualTo(2L);
                assertThat(row.getResourceCode()).isEqualTo("stock");
                assertThat(row.getActionCode()).isEqualTo("read");
                assertThat(row.getScopeType()).isEqualTo("none");
                assertThat(row.getScopeConfig()).isEqualTo(Map.of("limit", 1));
            });
            var savepoint = session.getConnection().setSavepoint();
            sql.execute("UPDATE ab_user_role SET expiry_date=CURRENT_DATE-1");
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 5L, 7L)).isEmpty();
            session.getConnection().rollback(savepoint);
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 5L, 7L)).hasSize(1);
            sql.execute("UPDATE ab_user SET is_enabled=false");
            assertThat(mapper.findHumanGrantScopes(100L, 1L, 5L, 7L)).isEmpty();
            session.rollback(true);
        }
    }
}

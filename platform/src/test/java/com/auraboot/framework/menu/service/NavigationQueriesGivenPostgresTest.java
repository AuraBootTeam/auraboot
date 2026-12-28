package com.auraboot.framework.menu.service;

import com.auraboot.framework.menu.mapper.MenuMapper;
import com.auraboot.framework.menu.mapper.MenuMapper.RoleSelection;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/** Runs the mapper SQL on isolated session-local tables in a supplied PostgreSQL database. */
@EnabledIfEnvironmentVariable(named = "MENU_TEST_JDBC_URL", matches = ".+")
class NavigationQueriesGivenPostgresTest {
    @Test
    void navigationReadsRespectTenantMembershipEffectiveGrantsAndRevocation() throws Exception {
        var db = new DriverManagerDataSource(System.getenv("MENU_TEST_JDBC_URL"),
                System.getenv("MENU_TEST_USER"), System.getenv("MENU_TEST_PASSWORD"));
        var config = new Configuration(new Environment("menu", new JdbcTransactionFactory(), db));
        config.addMapper(MenuMapper.class);
        try (var session = new SqlSessionFactoryBuilder().build(config).openSession(false);
             var sql = session.getConnection().createStatement()) {
            sql.execute("""
                SET LOCAL search_path TO pg_temp;
                CREATE TEMP TABLE ab_tenant(id bigint, name text, deleted_flag boolean DEFAULT false);
                CREATE TEMP TABLE ab_tenant_member(id bigint, tenant_id bigint, user_id bigint,
                    status text DEFAULT 'active', deleted_flag boolean DEFAULT false);
                CREATE TEMP TABLE ab_user_role(member_id bigint, tenant_id bigint, role_id bigint,
                    deleted_flag boolean DEFAULT false);
                CREATE TEMP TABLE ab_role(id bigint, tenant_id bigint, code text,
                    status text DEFAULT 'active', deleted_flag boolean DEFAULT false);
                CREATE TEMP TABLE ab_role_navigation_state(tenant_id bigint, role_id bigint);
                CREATE TEMP TABLE ab_role_navigation_menu(tenant_id bigint, role_id bigint, menu_pid text);
                CREATE TEMP TABLE ab_permission(id bigint, tenant_id bigint, code text,
                    status text DEFAULT 'active', deleted_flag boolean DEFAULT false);
                CREATE TEMP TABLE ab_role_permission(tenant_id bigint, role_id bigint, permission_id bigint,
                    grant_type text DEFAULT 'grant', status text DEFAULT 'active', deleted_flag boolean DEFAULT false,
                    effective_date date, expiry_date date);
                INSERT INTO ab_tenant VALUES (1,'System'), (2,'Business');
                INSERT INTO ab_tenant_member VALUES (10,1,7,DEFAULT), (20,2,8,DEFAULT), (30,1,9,'inactive'), (40,1,10,DEFAULT);
                INSERT INTO ab_user_role VALUES (10,1,11), (20,2,22), (30,1,11), (40,1,22);
                INSERT INTO ab_role VALUES (11,1,'platform_admin'), (22,2,'platform_admin'), (23,2,'reader');
                INSERT INTO ab_role_navigation_state VALUES (2,22), (2,23);
                INSERT INTO ab_role_navigation_menu VALUES (2,22,'chosen'), (1,23,'other');
                INSERT INTO ab_permission VALUES (1,2,'read'), (2,2,'denied'), (3,1,'other'),
                    (4,2,'expired'), (5,2,'future');
                INSERT INTO ab_permission VALUES (6,2,'inactive','inactive',false), (7,2,'deleted','active',true);
                INSERT INTO ab_role_permission VALUES (2,22,1), (2,22,3), (2,22,6), (2,22,7);
                INSERT INTO ab_role_permission VALUES (2,22,2,'deny');
                INSERT INTO ab_role_permission(tenant_id,role_id,permission_id,effective_date,expiry_date)
                    VALUES (2,23,4,NULL,CURRENT_DATE-1), (2,23,5,CURRENT_DATE+1,NULL);
                """);
            var mapper = session.getMapper(MenuMapper.class);
            assertThat(mapper.hasPlatformConsoleEntry(7L)).isTrue();
            for (long user : new long[]{8, 9, 10, 99}) assertThat(mapper.hasPlatformConsoleEntry(user)).isFalse();
            var roles = Set.of(22L, 23L);
            assertThat(mapper.findRoleSelections(2L, roles)).containsExactlyInAnyOrder(
                    new RoleSelection(22L, "chosen"), new RoleSelection(23L, null));
            assertThat(mapper.findLegacyNavigationCodes(2L, roles)).containsExactly("read");
            sql.execute("UPDATE ab_role_permission SET deleted_flag = true WHERE permission_id = 1");
            assertThat(mapper.findLegacyNavigationCodes(2L, roles)).isEmpty();
            session.rollback(true);
        }
    }
}

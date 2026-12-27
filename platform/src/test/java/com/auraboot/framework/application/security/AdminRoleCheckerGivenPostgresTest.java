package com.auraboot.framework.application.security;

import com.auraboot.framework.permission.enums.RoleCodes;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import static org.junit.jupiter.api.Assertions.*;

@EnabledIfEnvironmentVariable(named = "ADMIN_ROLE_PROBE_JDBC_URL", matches = ".+")
class AdminRoleCheckerGivenPostgresTest {
    @Test
    void sameTransactionRevocationAndTenantAndOperatorIsolation() {
        var source = new DriverManagerDataSource(System.getenv("ADMIN_ROLE_PROBE_JDBC_URL"),
                System.getenv("ADMIN_ROLE_PROBE_USER"), System.getenv("ADMIN_ROLE_PROBE_PASSWORD"));
        var jdbc = new JdbcTemplate(source);
        var tx = new TransactionTemplate(new DataSourceTransactionManager(source));
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        var checker = new AdminRoleChecker(jdbc, new SimpleMeterRegistry());
        tx.executeWithoutResult(status -> {
            status.setRollbackOnly();
            jdbc.execute("SET LOCAL search_path TO pg_temp, pg_catalog");
            jdbc.execute("CREATE TEMP TABLE ab_user (id bigint, is_enabled boolean, deleted_flag boolean) ON COMMIT DROP");
            jdbc.execute("CREATE TEMP TABLE ab_tenant_member (id bigint, user_id bigint, tenant_id bigint, status text, deleted_flag boolean) ON COMMIT DROP");
            jdbc.execute("CREATE TEMP TABLE ab_role (id bigint, code text, tenant_id bigint, status text, deleted_flag boolean) ON COMMIT DROP");
            jdbc.execute("CREATE TEMP TABLE ab_user_role (member_id bigint, role_id bigint, tenant_id bigint, status text, deleted_flag boolean, effective_date date, expiry_date date) ON COMMIT DROP");
            jdbc.execute("INSERT INTO pg_temp.ab_user VALUES (1,true,false),(2,true,false)");
            jdbc.execute("INSERT INTO pg_temp.ab_tenant_member VALUES (10,1,7,'active',false),(11,1,8,'active',false),(12,2,7,'active',false)");
            jdbc.update("INSERT INTO pg_temp.ab_role VALUES (21,?,7,'active',false),(22,'operator',7,'active',false)", RoleCodes.TENANT_ADMIN);
            jdbc.execute("INSERT INTO pg_temp.ab_user_role VALUES (10,21,7,'active',false,null,null),(12,22,7,'active',false,null,null)");
            assertTrue(checker.hasRole(7L, 1L, RoleCodes.TENANT_ADMIN));
            assertFalse(checker.hasRole(8L, 1L, RoleCodes.TENANT_ADMIN));
            assertFalse(checker.hasRole(7L, 2L, RoleCodes.TENANT_ADMIN));
            assertTrue(checker.hasRole(7L, 2L, "operator"));
            assertEquals(1, jdbc.update("UPDATE pg_temp.ab_user_role SET deleted_flag=true WHERE member_id=10"));
            assertFalse(checker.hasRole(7L, 1L, RoleCodes.TENANT_ADMIN));
            assertEquals(1, jdbc.update("UPDATE pg_temp.ab_user_role SET deleted_flag=false WHERE member_id=10"));
            assertTrue(checker.hasRole(7L, 1L, RoleCodes.TENANT_ADMIN));
        });
    }
}

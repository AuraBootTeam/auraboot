package com.auraboot.framework.auth.service.impl;

import com.auraboot.framework.auth.dto.TokenRenewResponse;
import com.auraboot.framework.auth.mapper.UserSessionMapper;
import com.auraboot.framework.auth.service.SessionManagementService;
import com.auraboot.framework.auth.service.SessionRenewalService;
import com.auraboot.framework.auth.util.JwtUtil;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.tenant.service.TenantService;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserService;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.spring.MybatisSqlSessionFactoryBean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.SQLException;
import java.time.Duration;
import java.util.Date;
import java.util.Objects;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.*;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.*;

/** Two database transactions on an isolated copy of the migrated session table. No real credentials. */
@EnabledIfEnvironmentVariable(named = "SESSION_RENEWAL_PG", matches = "true")
class SessionRenewalPostgresTest {
    @EnableTransactionManagement
    static class Transactions {}

    private final String schema = "renew_" + UUID.randomUUID().toString().replace("-", "");
    private final AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext();
    private final ExecutorService peer = Executors.newSingleThreadExecutor();
    private final JwtUtil jwt = mock(JwtUtil.class);
    private JdbcTemplate db;
    private TransactionTemplate tx;
    private SessionManagementService sessions;
    private SessionRenewalService renewal;

    @BeforeEach void prepare() throws Exception {
        String url = System.getenv("TEST_DATABASE_URL");
        assertThat(url).matches("jdbc:postgresql://127[.]0[.]0[.]1:[0-9]+/business");
        var source = new DriverManagerDataSource(url, System.getenv("TEST_DATABASE_USERNAME"),
                System.getenv("TEST_DATABASE_PASSWORD"));
        new JdbcTemplate(source).execute("CREATE SCHEMA " + schema);
        var options = new Properties();
        options.setProperty("currentSchema", schema);
        options.setProperty("options", "-c statement_timeout=6000");
        source.setConnectionProperties(options);
        db = new JdbcTemplate(source);
        db.execute("CREATE TABLE ab_user_session (LIKE public.ab_user_session INCLUDING ALL)");
        db.update("INSERT INTO ab_user_session(id,pid,user_id,token_hash) VALUES (7,'fixture',1,'placeholder')");

        var config = new MybatisConfiguration();
        config.setMapUnderscoreToCamelCase(true);
        config.addMapper(UserSessionMapper.class);
        var factory = new MybatisSqlSessionFactoryBean();
        factory.setConfiguration(config);
        factory.setDataSource(source);
        var mapper = new SqlSessionTemplate(Objects.requireNonNull(factory.getObject())).getMapper(UserSessionMapper.class);
        tx = new TransactionTemplate(new DataSourceTransactionManager(source));
        context.register(Transactions.class, SessionManagementServiceImpl.class, SessionRenewalServiceImpl.class);
        context.registerBean(DataSourceTransactionManager.class, () -> (DataSourceTransactionManager) tx.getTransactionManager());
        context.registerBean(UserSessionMapper.class, () -> mapper);
        context.getBeanFactory().registerSingleton("jwtUtil", jwt);
        var user = new User();
        user.setId(1L);
        var users = mock(UserService.class);
        when(users.findByPid("owner")).thenReturn(user);
        context.registerBean(UserService.class, () -> users);
        context.registerBean(TenantService.class, () -> mock(TenantService.class));
        context.registerBean(TenantMemberService.class, () -> mock(TenantMemberService.class));
        context.refresh();
        sessions = context.getBean(SessionManagementService.class);
        renewal = context.getBean(SessionRenewalService.class);
        when(jwt.extractSessionId("input")).thenReturn("fixture");
        when(jwt.extractTenantId("input")).thenReturn(null);
        when(jwt.extractIdentifier("input")).thenReturn("owner");
        when(jwt.renewSessionToken("input", "fixture")).thenReturn("output");
        when(jwt.extractExpiration("output")).thenReturn(new Date(2_000_000_000_000L));
    }

    @AfterEach void close() throws Exception {
        peer.shutdownNow();
        assertThat(peer.awaitTermination(8, TimeUnit.SECONDS)).isTrue();
        context.close();
        if (db != null) db.execute("DROP SCHEMA " + schema + " CASCADE");
    }

    private void awaitWaiter() {
        Integer holder = db.queryForObject("SELECT pg_backend_pid()", Integer.class);
        await().pollInterval(Duration.ofMillis(15)).atMost(Duration.ofSeconds(2)).until(() ->
                Boolean.TRUE.equals(db.queryForObject("""
                        SELECT EXISTS (SELECT FROM pg_stat_activity
                          WHERE datname=current_database() AND ?=ANY(pg_blocking_pids(pid)))
                        """, Boolean.class, holder)));
    }

    private CompletableFuture<TokenRenewResponse> revokeFirst(boolean rollback) {
        return tx.execute(status -> {
            sessions.revokeAllSessions(1L);
            var result = CompletableFuture.supplyAsync(() -> renewal.renew("input", null, null), peer);
            awaitWaiter();
            assertThat(result).isNotDone();
            if (rollback) status.setRollbackOnly();
            return result;
        });
    }

    @Test void committedRevocationPreventsIssuanceAfterInitialSnapshot() {
        var pending = revokeFirst(false);
        assertThatThrownBy(() -> pending.get(5, TimeUnit.SECONDS)).hasCauseInstanceOf(BusinessException.class);
        verify(jwt, never()).renewSessionToken(any(), any());
        assertThat(sessions.getActiveSessions(1L)).isEmpty();
    }

    @Test void rolledBackRevocationAllowsRenewalOnSameRow() throws Exception {
        assertThat(revokeFirst(true).get(5, TimeUnit.SECONDS).getJwt()).isEqualTo("output");
        assertThat(sessions.getActiveSessions(1L)).singleElement().satisfies(row -> assertThat(row.getId()).isEqualTo(7L));
    }

    @Test void renewalHoldsRowUntilCommitThenLogoutFinishes() throws Exception {
        var released = new CompletableFuture<Void>();
        when(jwt.renewSessionToken("input", "fixture")).thenAnswer(invocation -> {
            CompletableFuture.runAsync(() -> sessions.revokeSession(1L, "fixture"), peer)
                    .whenComplete((v, failure) -> {
                        if (failure != null) released.completeExceptionally(failure);
                        else released.complete(null);
                    });
            awaitWaiter();
            return "output";
        });
        assertThat(renewal.renew("input", null, null).getJwt()).isEqualTo("output");
        released.get(5, TimeUnit.SECONDS);
        assertThat(sessions.getActiveSessions(1L)).isEmpty();
        assertThat(db.queryForObject("SELECT count(*) FROM ab_user_session WHERE revoked_at IS NOT NULL", Integer.class))
                .isEqualTo(1);
    }

    @Test void lockTimeoutNeverIssuesAndDoesNotPoisonTheNextTransaction() {
        tx.executeWithoutResult(status -> {
            sessions.revokeAllSessions(1L);
            var result = CompletableFuture.supplyAsync(() -> renewal.renew("input", null, null), peer);
            awaitWaiter();
            assertThatThrownBy(() -> result.get(5, TimeUnit.SECONDS))
                    .rootCause().isInstanceOfSatisfying(SQLException.class,
                            error -> assertThat(error.getSQLState()).isEqualTo("57014"));
            verify(jwt, never()).renewSessionToken(any(), any());
            status.setRollbackOnly();
        });
        assertThat(renewal.renew("input", null, null).getJwt()).isEqualTo("output");
    }

    @Test void independentLoginsDoNotBlockOneAnother() {
        db.update("INSERT INTO ab_user_session(id,pid,user_id,tenant_id,token_hash) VALUES (8,'other',1,10,'other')");
        var first = sessions.findByToken("input");
        tx.executeWithoutResult(status -> {
            assertThat(sessions.lockForRenewal(first, 1L, null)).isTrue();
            var result = CompletableFuture.supplyAsync(() -> tx.execute(ignored -> {
                var row = sessions.getActiveSessions(1L).stream()
                        .filter(s -> s.getId().equals(8L)).findFirst().orElseThrow();
                assertThat(sessions.lockForRenewal(row, 1L, null)).isFalse();
                return sessions.lockForRenewal(row, 1L, 10L);
            }), peer);
            assertThat(result).succeedsWithin(Duration.ofSeconds(2)).isEqualTo(true);
        });
    }

    @Test void lockRequiresTransactionAndExactBinding() {
        var row = sessions.findByToken("input");
        assertThatThrownBy(() -> sessions.lockForRenewal(row, 1L, null))
                .isInstanceOf(IllegalTransactionStateException.class);
        tx.executeWithoutResult(status -> {
            assertThat(sessions.lockForRenewal(row, 2L, null)).isFalse();
            assertThat(sessions.lockForRenewal(row, 1L, 10L)).isFalse();
            assertThat(sessions.lockForRenewal(row, 1L, null)).isTrue();
            sessions.revokeAllSessions(1L);
            assertThat(sessions.lockForRenewal(row, 1L, null)).isFalse();
        });
    }
}

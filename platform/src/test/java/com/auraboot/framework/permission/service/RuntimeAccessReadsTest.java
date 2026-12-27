package com.auraboot.framework.permission.service;

import com.auraboot.framework.application.tenant.MetaContext;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import java.sql.ResultSet;
import java.sql.Connection;
import java.util.concurrent.atomic.AtomicInteger;
import static org.springframework.transaction.support.TransactionSynchronizationManager.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class RuntimeAccessReadsTest {
    private int read(RuntimeAccessReads service, AtomicInteger count) {
        return read(service, count, RuntimeAccessReads.Input.ACCESS);
    }

    private int read(RuntimeAccessReads service, AtomicInteger count, RuntimeAccessReads.Input kind) {
        initSynchronization();
        setActualTransactionActive(true);
        setCurrentTransactionReadOnly(true);
        setCurrentTransactionIsolationLevel(Connection.TRANSACTION_REPEATABLE_READ);
        try {
            return service.lookup(8L, "scope", kind, count::incrementAndGet);
        } finally {
            getSynchronizations().forEach(s -> s.afterCompletion(0));
            clear();
        }
    }

    @Test
    void reusesOnlyMatchingActorAndGenerationInReadOnlySnapshots() throws Exception {
        var rs = mock(ResultSet.class);
        var service = new RuntimeAccessReads(mock(JdbcTemplate.class,
                call -> call.getArgument(1, RowMapper.class).mapRow(rs, 0)));
        var count = new AtomicInteger();
        MetaContext.setContext(8L, 42L, "user", "test");
        try {
            MetaContext.setEnvironmentId(3L);
            MetaContext.setMemberId(9L);
            assertThat(read(service, count)).isOne();
            assertThat(read(service, count)).isOne();
            when(rs.getLong(4)).thenReturn(1L);
            assertThat(read(service, count)).isEqualTo(2);
            MetaContext.setMemberId(10L);
            assertThat(read(service, count)).isEqualTo(3);
            assertThat(service.read(8L, "scope", count::incrementAndGet)).isEqualTo(4);
        } finally { MetaContext.clear(); }
    }

    @Test void policyAndDomainVersionsAreIndependentAndRequireInstalledTriggers() throws Exception {
        var rs = mock(ResultSet.class);
        var service = new RuntimeAccessReads(mock(JdbcTemplate.class,
                call -> call.getArgument(1, RowMapper.class).mapRow(rs, 0)));
        var n = new AtomicInteger();
        MetaContext.setContext(8L, 42L, "user", "test");
        try {
            MetaContext.setMemberId(9L);
            var policy = RuntimeAccessReads.Input.POLICY;
            var domain = RuntimeAccessReads.Input.DOMAIN;
            assertThat(read(service, n, policy)).isOne();
            assertThat(read(service, n, policy)).isEqualTo(2);
            var projection = RuntimeAccessReads.Input.PROJECTION;
            var reads = new AtomicInteger();
            assertThat(read(service, reads, projection)).isEqualTo(1);
            assertThat(read(service, reads, projection)).isEqualTo(2);
            when(rs.getLong(14)).thenReturn(1L);
            assertThat(read(service, reads, projection)).isEqualTo(3);
            assertThat(read(service, reads, projection)).isEqualTo(3);
            when(rs.getLong(13)).thenReturn(9L);
            assertThat(read(service, reads, projection)).isEqualTo(4);
            when(rs.getLong(8)).thenReturn(3L);
            assertThat(read(service, reads, projection)).isEqualTo(5);
            when(rs.getLong(12)).thenReturn(1L);
            assertThat(read(service, n, policy)).isEqualTo(3);
            assertThat(read(service, n, domain)).isEqualTo(4);
            when(rs.getLong(9)).thenReturn(5L);
            assertThat(read(service, n, policy)).isEqualTo(5);
            assertThat(read(service, n, domain)).isEqualTo(4);
            when(rs.getLong(10)).thenReturn(6L);
            assertThat(read(service, n, policy)).isEqualTo(5);
            assertThat(read(service, n, domain)).isEqualTo(6);
        } finally { MetaContext.clear(); }
    }
}

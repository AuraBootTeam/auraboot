package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Allocate outside the repeatable-read command snapshot. Rolled-back commands may leave gaps. */
@Component
@RequiredArgsConstructor
public class CommandCodeCounter {
    private final JdbcTemplate jdbc;

    @Transactional(propagation = Propagation.REQUIRES_NEW, isolation = Isolation.READ_COMMITTED)
    public long reserve(String tableName, String fieldCode, String prefix, long minimum) {
        Long tenant = MetaContext.getCurrentTenantId();
        if (tenant == null || tenant <= 0) throw new SecurityException("AUTO_CODE_TENANT_REQUIRED");
        Long value = jdbc.queryForObject("""
                INSERT INTO ab_command_code_counter (tenant_id, table_name, field_code, code_prefix, last_value)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, table_name, field_code, code_prefix) DO UPDATE
                SET last_value = GREATEST(ab_command_code_counter.last_value + 1, EXCLUDED.last_value)
                RETURNING last_value
                """, Long.class, tenant, tableName, fieldCode, prefix, minimum);
        if (value == null || value < minimum) throw new IllegalStateException("AUTO_CODE_ALLOCATION_FAILED");
        return value;
    }
}

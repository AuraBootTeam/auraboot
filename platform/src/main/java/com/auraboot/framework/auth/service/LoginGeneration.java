package com.auraboot.framework.auth.service;

import com.auraboot.framework.user.mapper.UserMapper.LoginRow;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Duration;
import java.time.Instant;
import java.util.function.Supplier;

/** Tenant and account generations are committed with their source rows. Sessions stay live. */
@Component
public final class LoginGeneration {
    public enum Scope { IDENTITY, NAVIGATION, PAGE }

    public record Stamp(long tenant, long reset, long account, long membership, long access, long globalAccess) {}
    public record HomeClock(long ready, long bootstrap, long layout, long spaces, long memberships, Long user) {}
    public record Shell(long navigation, long revision, long global, String databaseDay, String tenantName,
                        HomeClock home) {}
    record Verified(LoginRow row, Stamp stamp, Shell shell) {}
    private record Proof(Stamp stamp, Long sessionId, Boolean revoked, Instant expires, Shell shell) {}
    private record Identity(String subject, long tenant) {}
    private record Profile(Stamp stamp, LoginRow row) {}

    private final JdbcTemplate jdbc;
    private final Cache<Identity, Profile> identities = Caffeine.newBuilder().maximumSize(4096)
            .expireAfterAccess(Duration.ofMinutes(5)).build();

    public LoginGeneration(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    Verified read(String pid, Long tenant, String sid, Supplier<LoginRow> loader) {
        return read(pid, tenant, sid, loader, Scope.IDENTITY);
    }

    Verified read(String pid, Long tenant, String sid, Supplier<LoginRow> loader, Scope scope) {
        if (tenant == null || sid == null || sid.isBlank() || TransactionSynchronizationManager.isActualTransactionActive()) {
            return new Verified(loader.get(), null, null);
        }
        // Shell metadata must come from this live verification, never the cached profile.
        boolean shell = scope != Scope.IDENTITY;
        boolean page = scope == Scope.PAGE;
        String extra = shell ? """
                , ab_runtime_generation(base.tenant,'navigation'),
                  ab_runtime_generation(base.tenant,'runtime:shell'),
                  ab_runtime_generation(0,'runtime:shell'), CURRENT_DATE::text
                """ : "";
        if (page) extra += """
                , (SELECT name FROM ab_tenant WHERE id=base.tenant AND deleted_flag IS NOT TRUE),
                  ab_runtime_generation(0,'home:ready'), ab_runtime_generation(0,'home:bootstrap'),
                  ab_runtime_generation(base.tenant,'home:layout'), ab_runtime_generation(0,'home:spaces'),
                  ab_runtime_generation(0,'home:member:' || s.user_id), s.user_id
                """;
        var proof = jdbc.queryForObject("""
            SELECT ab_runtime_generation(0,'runtime:reset'),
                   ab_runtime_generation(0,'runtime:user:' || ?),
                   ab_runtime_generation(?,'runtime:membership'),
                   ab_runtime_generation(?,'runtime:access'),
                   ab_runtime_generation(0,'runtime:access'),
                   s.id, s.revoked, s.impersonation_expires_at
            %s
            FROM (VALUES (CAST(? AS bigint))) AS base(tenant) LEFT JOIN ab_user_session s ON s.pid=?
            """.formatted(extra), (rs, i) -> {
            var expiry = rs.getTimestamp(8);
            return new Proof(new Stamp(tenant, rs.getLong(1), rs.getLong(2), rs.getLong(3),
                    rs.getLong(4), rs.getLong(5)), rs.getObject(6, Long.class), rs.getObject(7, Boolean.class),
                    expiry == null ? null : expiry.toInstant(), shell
                            ? new Shell(rs.getLong(9), rs.getLong(10), rs.getLong(11), rs.getString(12), page ? rs.getString(13) : null,
                                page ? new HomeClock(rs.getLong(14), rs.getLong(15), rs.getLong(16),
                                        rs.getLong(17), rs.getLong(18), rs.getObject(19, Long.class)) : null)
                            : null);
        }, pid, tenant, tenant, tenant, sid);
        var key = new Identity(pid, tenant);
        var cached = identities.getIfPresent(key);
        if (cached != null && cached.stamp().equals(proof.stamp())) {
            return new Verified(session(cached.row(), proof.sessionId(), proof.revoked(), proof.expires()), proof.stamp(), proof.shell());
        }
        var row = loader.get();
        if (row != null && row.sessionId() != null && !Boolean.TRUE.equals(row.revoked())) {
            // The shared profile never holds the caller's SID, expiry or revocation state.
            identities.put(key, new Profile(proof.stamp(), session(row, null, null, null)));
        }
        return new Verified(row, proof.stamp(), proof.shell());
    }

    private static LoginRow session(LoginRow row, Long id, Boolean revoked, Instant expires) {
        return new LoginRow(row.userId(), row.pid(), row.name(), row.email(), row.mobile(), row.imgId(),
                row.enabled(), row.accountValid(), row.unlocked(), row.credentialsValid(), row.securityVersion(),
                row.memberId(), row.memberStatus(), row.bindings(), id, revoked, expires, row.defaultEnvironmentId());
    }
}

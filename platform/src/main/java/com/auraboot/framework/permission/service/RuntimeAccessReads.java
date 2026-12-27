package com.auraboot.framework.permission.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import java.time.Duration;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;

/** Reuse read-only configuration under the exact MVCC generation; never cache an allow/deny result. */
@Component
public final class RuntimeAccessReads {
    private record Actor(Long tenant, Long user, Long member, Long environment) {}
    private record Clock(long reset, long account, long membership, long access, long global, String day) {}
    private record Revisions(Clock access, long views, long page, long policies, long domains, long preferences, long ready, long projection, long installed) {}
    public enum Input { ACCESS, VIEW, POLICY, DOMAIN, PREFERENCE, PROJECTION }
    private record InputKey(Input kind, long revision, Object input) {}
    public record PageRevision(long reset, long version) {}
    private record Key(Actor actor, Clock clock, Object input) {}
    private final JdbcTemplate jdbc;
    private final Cache<Key, Object> snapshots = Caffeine.newBuilder().maximumSize(8192)
            .expireAfterAccess(Duration.ofMinutes(5)).build();

    public RuntimeAccessReads(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    private Revisions clock(Actor actor) {
        return jdbc.queryForObject("""
            SELECT g.reset_revision, g.account, v.membership, v.access_revision, g.access_revision,
                   CURRENT_DATE::text, v.views, v.page, v.policies, v.domains, v.shell,
                   g.policy_ready, v.projection, g.projection_ready
            FROM ab_user u CROSS JOIN LATERAL (
                SELECT max(revision) FILTER (WHERE scope_key='runtime:reset') AS reset_revision,
                       max(revision) FILTER (WHERE scope_key='runtime:user:' || u.pid) AS account,
                       max(revision) FILTER (WHERE scope_key='runtime:access') AS access_revision,
                       max(revision) FILTER (WHERE scope_key='runtime:policy-inputs-ready') AS policy_ready,
                       max(revision) FILTER (WHERE scope_key='runtime:projection-ready') AS projection_ready
                FROM ab_metadata_scope_revision
                WHERE tenant_id=0 AND scope_key IN ('runtime:reset','runtime:user:' || u.pid,'runtime:access',
                    'runtime:policy-inputs-ready','runtime:projection-ready')
            ) g CROSS JOIN (
                SELECT max(revision) FILTER (WHERE scope_key='runtime:membership') AS membership,
                       max(revision) FILTER (WHERE scope_key='runtime:access') AS access_revision,
                       max(revision) FILTER (WHERE scope_key='runtime:views') AS views,
                       max(revision) FILTER (WHERE scope_key='runtime:page') AS page,
                       max(revision) FILTER (WHERE scope_key='runtime:policies') AS policies,
                       max(revision) FILTER (WHERE scope_key='runtime:domains') AS domains,
                       max(revision) FILTER (WHERE scope_key='runtime:shell') AS shell,
                       max(revision) FILTER (WHERE scope_key='runtime:projection') AS projection
                FROM ab_metadata_scope_revision
                WHERE tenant_id=? AND scope_key IN ('runtime:membership','runtime:access','runtime:views',
                     'runtime:page','runtime:policies','runtime:domains','runtime:shell','runtime:projection')
            ) v WHERE u.id=?
            """, (rs,i) -> new Revisions(new Clock(rs.getLong(1), rs.getLong(2), rs.getLong(3),
                    rs.getLong(4), rs.getLong(5), rs.getString(6)), rs.getLong(7), rs.getLong(8),
                    rs.getLong(9), rs.getLong(10), rs.getLong(11), rs.getLong(12), rs.getLong(13), rs.getLong(14)),
                actor.tenant(), actor.user());
    }

    private Actor actor(Long tenant) {
        if (!SnapshotTransactionMemo.isActive() || !MetaContext.exists() || tenant == null
                || !Objects.equals(tenant, MetaContext.getCurrentTenantId())
                || MetaContext.hasCommandPermitScope() || MetaContext.isTenantFilterBypassed()
                || MetaContext.isEnvFilterBypassed()) return null;
        var actor = new Actor(tenant, MetaContext.getCurrentUserId(), MetaContext.getCurrentMemberId(),
                MetaContext.getCurrentEnvironmentId());
        if (actor.user() == null || actor.member() == null) return null;
        return actor;
    }

    public PageRevision pageRevision(Long tenant) {
        var actor = actor(tenant);
        if (actor == null) return null;
        var versions = SnapshotTransactionMemo.get(actor, () -> clock(actor));
        return new PageRevision(versions.access().reset(), versions.page());
    }

    /** Only for private, read-only inputs. User-facing DTOs must be copied by the caller. */
    public <T> T read(Long tenant, Object input, Supplier<T> loader) {
        return lookup(tenant, input, Input.ACCESS, loader);
    }

    public <T> T readView(Long tenant, Object input, Supplier<T> loader) {
        return lookup(tenant, input, Input.VIEW, loader);
    }

    @SuppressWarnings("unchecked")
    public <T> T lookup(Long tenant, Object input, Input kind, Supplier<T> loader) {
        var actor = actor(tenant);
        if (actor == null) return loader.get();
        var generation = SnapshotTransactionMemo.get(actor, () -> clock(actor));
        if (generation.ready() == 0 && (kind == Input.POLICY || kind == Input.DOMAIN)) return loader.get();
        if (kind == Input.PROJECTION) {
            if (generation.installed() == 0) return loader.get();
            input = List.of(generation.page(), generation.installed(), input);
        }
        long revision = switch (kind) {
            case ACCESS -> 0;
            case VIEW -> generation.views();
            case POLICY -> generation.policies();
            case DOMAIN -> generation.domains();
            case PREFERENCE -> generation.preferences();
            case PROJECTION -> generation.projection();
        };
        var key = new Key(actor, generation.access(), new InputKey(kind, revision, input));
        Object cached = snapshots.getIfPresent(key);
        if (cached != null) return (T) cached;
        T value = loader.get();
        if (value != null && (!(value instanceof java.util.Collection<?> rows) || rows.size() <= 512)) snapshots.put(key, value);
        return value;
    }
}

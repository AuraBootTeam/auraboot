package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import lombok.RequiredArgsConstructor;
import org.springframework.cache.CacheManager;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;

/** One generation per read-only catalogue traversal. Never share a user projection. */
@Component
@RequiredArgsConstructor
public class MetadataRevision {
    private final MetadataRevisionMapper revisions;
    private final CacheManager caches;
    // Local housekeeping only. Database revisions remain the sole authority for reads.
    private final Cache<Long, Long> observed = Caffeine.newBuilder().maximumSize(10_000).build();
    private record Scope(long tenant, long revision) {}
    private final ThreadLocal<Scope> traversal = new ThreadLocal<>();

    private long current(long tenant) {
        Long previous = observed.getIfPresent(tenant);
        long token = revisions.current(tenant);
        if (Objects.equals(previous, token)) return token;
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override public void afterCommit() {
                    retire(tenant, previous, token);
                }
            });
        } else if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            retire(tenant, previous, token);
        }
        return token;
    }

    private void retire(long tenant, Long previous, long token) {
        if (previous == null) {
            observed.asMap().putIfAbsent(tenant, token);
            return;
        }
        // Compare observations, not sequence order. A delayed commit must not evict
        // the generation installed by another reader in the meantime.
        if (!observed.asMap().replace(tenant, previous, token)) return;
        String prefix = tenant + ":v" + previous + ":";
        for (String region : List.of("dictData", "modelFieldBindings")) {
            var cache = caches.getCache(region);
            if (cache != null && cache.getNativeCache() instanceof Cache<?, ?> local) {
                // Each JVM observes its own transition. Do not broadcast thousands of evictions.
                local.asMap().keySet().removeIf(key -> key instanceof String s && s.startsWith(prefix));
            }
        }
    }

    public String suffix() {
        Long tenant = MetaContext.getCurrentTenantId();
        if (tenant == null) throw new IllegalStateException("Metadata cache requires tenant");
        Scope scope = traversal.get();
        long token = scope != null && scope.tenant() == tenant ? scope.revision() : current(tenant);
        return tenant + ":v" + token;
    }

    public <T> T readCatalog(Supplier<T> reader) {
        long tenant = MetaContext.getCurrentTenantId();
        Scope previous = traversal.get();
        traversal.set(new Scope(tenant, current(tenant)));
        try {
            return reader.get();
        } finally {
            if (previous == null) traversal.remove();
            else traversal.set(previous);
        }
    }
}

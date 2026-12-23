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

import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;

/** One generation per read-only catalogue traversal. Never share a user projection. */
@Component
@RequiredArgsConstructor
public class MetadataRevision {
    private final MetadataRevisionMapper revisions;
    private final CacheManager caches;
    // Local housekeeping only. Database revisions remain the sole authority for reads.
    private record Identity(long tenant, String key) {}
    private final Cache<Identity, Long> observed = Caffeine.newBuilder().maximumSize(10_000).build();
    private record Scope(long tenant, Map<String, Long> tokens) {}
    private final ThreadLocal<Scope> traversal = new ThreadLocal<>();

    private void observe(Identity id, long token) {
        Long previous = observed.getIfPresent(id);
        if (Objects.equals(previous, token)) return;
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override public void afterCommit() {
                    retire(id, previous, token);
                }
            });
        } else if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            retire(id, previous, token);
        }
    }

    private void retire(Identity id, Long previous, long token) {
        if (previous == null) {
            observed.asMap().putIfAbsent(id, token);
            return;
        }
        if (!observed.asMap().replace(id, previous, token)) return;
        String prefix = id.tenant() + ":v" + previous + ":";
        boolean fields = id.key().equals("fields");
        var cache = caches.getCache(fields ? "modelFieldBindings" : "catalogDictData");
        if (cache != null && cache.getNativeCache() instanceof Cache<?, ?> local) {
            // No broadcast. A dictionary transition retires exactly one local entry.
            if (fields) {
                local.asMap().keySet().removeIf(key -> key instanceof String s && s.startsWith(prefix));
            } else {
                local.asMap().remove(prefix + id.key());
            }
        }
    }

    public String suffix() {
        return suffix("fields");
    }

    public String dictionaryKey(String key) {
        return suffix(key) + ":" + key;
    }

    private String suffix(String key) {
        Long tenant = MetaContext.getCurrentTenantId();
        if (tenant == null) throw new IllegalStateException("Metadata cache requires tenant");
        Scope scope = traversal.get();
        long token = scope != null && scope.tenant() == tenant
                ? scope.tokens().getOrDefault(key, 0L) : revisions.current(tenant, key);
        observe(new Identity(tenant, key), token);
        return tenant + ":v" + token;
    }

    public <T> T readCatalog(Supplier<T> reader) {
        long tenant = MetaContext.getCurrentTenantId();
        Scope previous = traversal.get();
        Map<String, Long> tokens = new HashMap<>();
        for (var entry : revisions.catalog(tenant)) tokens.put(entry.scopeKey(), entry.revision());
        traversal.set(new Scope(tenant, tokens));
        try {
            return reader.get();
        } finally {
            if (previous == null) traversal.remove();
            else traversal.set(previous);
        }
    }
}

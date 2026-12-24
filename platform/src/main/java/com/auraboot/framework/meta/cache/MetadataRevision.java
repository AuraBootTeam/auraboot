package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import com.auraboot.framework.meta.dto.MetaFieldDTO;
import com.auraboot.framework.meta.entity.Dict;
import com.auraboot.framework.meta.entity.DictItem;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import lombok.RequiredArgsConstructor;
import org.springframework.cache.CacheManager;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.HashMap;
import java.util.Map;
import java.util.List;
import java.util.ArrayList;
import java.util.Collection;
import java.util.function.Function;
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
        var cache = caches.getCache(id.key().startsWith("model:") ? "modelFieldBindings" : "catalogDictData");
        if (cache != null && cache.getNativeCache() instanceof Cache<?, ?> local) {
            local.asMap().remove(prefix + id.key());
        }
    }

    public String modelKey(String pid) {
        return scopedKey("model:" + pid);
    }

    public Map<String, List<MetaFieldDTO>> models(Collection<String> pids,
            Function<List<String>, Map<String, List<MetaFieldDTO>>> loader) {
        return batch("modelFieldBindings", "model:", pids, loader);
    }

    public Map<String, Dict> dictionaries(Collection<String> codes, Function<List<String>, Map<String, Dict>> loader) {
        return batch("catalogDictData", "current:", codes, loader);
    }

    public Map<Long, List<DictItem>> items(Collection<Long> ids,
            Function<List<Long>, Map<Long, List<DictItem>>> loader) {
        return batch("catalogDictData", "items:", ids, loader);
    }

    /** Resolve raw metadata only. Never put a member-specific projection into the shared cache. */
    @SuppressWarnings("unchecked")
    private <K, V> Map<K, V> batch(String region, String prefix, Collection<K> keys,
                                  Function<List<K>, Map<K, V>> loader) {
        Scope scope = traversal.get();
        if (scope == null || !Objects.equals(MetaContext.getCurrentTenantId(), scope.tenant())) {
            throw new IllegalStateException("Matching tenant catalogue scope required");
        }
        var cache = Objects.requireNonNull(caches.getCache(region));
        Map<K, V> result = new HashMap<>();
        Map<K, String> missing = new HashMap<>();
        for (K key : keys) {
            String cacheKey = scopedKey(prefix + key);
            var hit = cache.get(cacheKey);
            if (hit == null) missing.put(key, cacheKey);
            else result.put(key, (V) hit.get());
        }
        var ids = new ArrayList<>(missing.keySet());
        for (int i = 0; i < ids.size(); i += 1000) {
            var chunk = ids.subList(i, Math.min(ids.size(), i + 1000));
            var loaded = loader.apply(chunk);
            for (K key : chunk) {
                V value = loaded.get(key);
                if (value != null) {
                    result.put(key, value);
                    cache.put(missing.get(key), value);
                }
            }
        }
        return result;
    }

    public String scopedKey(String key) {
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

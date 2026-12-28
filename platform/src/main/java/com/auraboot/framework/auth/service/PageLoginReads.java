package com.auraboot.framework.auth.service;


import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.LockSupport;
import java.util.function.Supplier;

/**
 * Share one immutable database read among concurrent page requests. The marker only enables
 * batching. It never holds identity data, a session verdict, or a permission decision.
 */
final class PageLoginReads<T> {
    record Key(String subject, Long tenant, String sid) {}

    private final Cache<Key, Boolean> pages = Caffeine.newBuilder().maximumSize(4096)
            .expireAfterWrite(Duration.ofSeconds(3)).build();
    private final ConcurrentHashMap<Key, CompletableFuture<T>> collecting = new ConcurrentHashMap<>();
    private final Runnable collect;

    PageLoginReads() {
        this(() -> LockSupport.parkNanos(2_000_000L));
    }

    PageLoginReads(Runnable collect) {
        this.collect = collect;
    }

    void begin(Key key) {
        if (key.sid() != null && !key.sid().isBlank()) pages.put(key, true);
    }

    T read(Key key, Supplier<T> loader) {
        if (key.sid() == null || pages.getIfPresent(key) == null
                || TransactionSynchronizationManager.isActualTransactionActive()) return loader.get();

        var result = new CompletableFuture<T>();
        var leader = collecting.putIfAbsent(key, result);
        if (leader != null) return leader.join();
        try {
            collect.run();
            // Close enrollment BEFORE acquiring the database snapshot. A request arriving
            // during SQL execution (e.g. after a revocation) always gets another read.
            collecting.remove(key, result);
            var row = loader.get();
            result.complete(row);
            return row;
        } catch (RuntimeException | Error error) {
            collecting.remove(key, result);
            result.completeExceptionally(error);
            throw error;
        }
    }
}

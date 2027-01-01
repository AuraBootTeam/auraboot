package com.auraboot.framework.auth.service;

import org.springframework.stereotype.Component;

import java.util.ArrayDeque;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.function.LongSupplier;

@Component
final class LocalRateLimitProvider implements RateLimitProvider {
    private static final int LOGIN_KEYS = 10_000;
    private static final int API_KEYS = 50_000;
    private final Map<Scope, Map<String, ArrayDeque<Long>>> buckets = new EnumMap<>(Scope.class);
    private final LongSupplier clock;

    LocalRateLimitProvider() {
        this(System::currentTimeMillis);
    }

    LocalRateLimitProvider(LongSupplier clock) {
        this.clock = clock;
    }

    @Override
    public synchronized Decision acquire(Scope scope, String key, int max, long windowMillis) {
        if (key == null || max <= 0 || windowMillis <= 0) throw new IllegalArgumentException("Invalid rate limit");
        var windows = buckets.computeIfAbsent(scope, ignored -> new HashMap<>());
        int capacity = scope == Scope.API ? API_KEYS : LOGIN_KEYS;
        if (windows.size() >= capacity && !windows.containsKey(key)) {
            return new Decision(false, 0, windowMillis);
        }
        long now = clock.getAsLong();
        var attempts = windows.computeIfAbsent(key, ignored -> new ArrayDeque<>());
        expire(attempts, scope, now - windowMillis);
        if (attempts.size() >= max) {
            long retry = attempts.getFirst() + windowMillis - now + (scope == Scope.API ? 1 : 0);
            return new Decision(false, 0, retry);
        }
        attempts.addLast(now);
        return new Decision(true, max - attempts.size(), 0);
    }

    @Override
    public synchronized void evict(Scope scope, long windowMillis) {
        var windows = buckets.get(scope);
        if (windows == null) return;
        long cutoff = clock.getAsLong() - windowMillis;
        windows.values().removeIf(attempts -> {
            expire(attempts, scope, cutoff);
            return attempts.isEmpty();
        });
    }

    private static void expire(ArrayDeque<Long> attempts, Scope scope, long cutoff) {
        // Preserve the distinct inclusive API and exclusive login lower bounds.
        while (!attempts.isEmpty() && (scope == Scope.API ? attempts.getFirst() < cutoff : attempts.getFirst() <= cutoff)) {
            attempts.removeFirst();
        }
    }
}

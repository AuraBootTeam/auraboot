package com.auraboot.framework.auth.service;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.Locale;
import java.util.function.LongSupplier;

/**
 * Sliding-window rate limiter for login attempts.
 * Tracks attempts per IP and per email independently.
 * <p>
 * Defaults: max 60 attempts per IP per minute, max 10 attempts per identifier per minute.
 * After exceeding the limit, further attempts are blocked until the window slides.
 * <p>
 * Stale entries are evicted every 5 minutes to prevent unbounded memory growth.
 * At MAX_KEYS, new keys are rejected until stale entries are evicted.
 *
 * @since 7.1.0
 */
@Component
public class LoginRateLimiter {

    private static final long WINDOW_MS = 60_000L;
    private static final int MAX_PER_IP = 60;
    private static final int MAX_PER_EMAIL = 10;
    private RateLimitProvider provider = new LocalRateLimitProvider();

    @org.springframework.beans.factory.annotation.Autowired
    void useProvider(RateLimitProvider provider) {
        this.provider = provider;
    }

    public LoginRateLimiter() {}

    LoginRateLimiter(LongSupplier clock) {
        provider = new LocalRateLimitProvider(clock);
    }

    public synchronized boolean isAllowed(String ip, String email) {
        if (ip != null && !provider.acquire(RateLimitProvider.Scope.LOGIN_IP, ip, MAX_PER_IP, WINDOW_MS).allowed()) {
            return false;
        }
        return email == null || provider.acquire(RateLimitProvider.Scope.LOGIN_IDENTIFIER,
                email.trim().toLowerCase(Locale.ROOT), MAX_PER_EMAIL, WINDOW_MS).allowed();
    }

    @Scheduled(fixedRate = 300_000)
    void evictStaleEntries() {
        provider.evict(RateLimitProvider.Scope.LOGIN_IP, WINDOW_MS);
        provider.evict(RateLimitProvider.Scope.LOGIN_IDENTIFIER, WINDOW_MS);
    }
}

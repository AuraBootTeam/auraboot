package com.auraboot.framework.auth.service;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;


/**
 * General-purpose sliding-window rate limiter for API endpoints.
 * <p>
 * Tracks attempts per key (IP, email, etc.) within a configurable window.
 * Each logical operation gets its own namespace to avoid cross-contamination.
 * <p>
 * Usage:
 * <pre>
 *   rateLimiter.isAllowed("login:ip:" + ip, 10);       // 10 per minute per IP for login
 *   rateLimiter.isAllowed("login:email:" + email, 5);   // 5 per minute per email for login
 *   rateLimiter.isAllowed("forgot-pwd:ip:" + ip, 3);    // 3 per minute per IP for password reset
 *   rateLimiter.isAllowed("reset-pwd:ip:" + ip, 5);     // 5 per minute per IP for token reset
 * </pre>
 */
@Component
public class ApiRateLimiter {

    private static final long WINDOW_MS = 60_000L;
    private RateLimitProvider provider = new LocalRateLimitProvider();

    @org.springframework.beans.factory.annotation.Autowired
    void useProvider(RateLimitProvider provider) {
        this.provider = provider;
    }

    public boolean isAllowed(String key, int max) {
        return max > 0 && provider.acquire(RateLimitProvider.Scope.API, key, max, WINDOW_MS).allowed();
    }

    @Scheduled(fixedRate = 300_000)
    void evictStaleEntries() {
        provider.evict(RateLimitProvider.Scope.API, WINDOW_MS);
    }
}

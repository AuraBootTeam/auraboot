package com.auraboot.framework.auth.service;

/** One atomic decision per dimension. Login charges IP before identifier, as before. */
public interface RateLimitProvider {
    enum Scope { LOGIN_IP, LOGIN_IDENTIFIER, API }
    record Decision(boolean allowed, int remaining, long retryAfterMillis) {}

    Decision acquire(Scope scope, String key, int max, long windowMillis);
    void evict(Scope scope, long windowMillis);
}

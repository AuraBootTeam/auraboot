package com.auraboot.framework.auth.service;

import java.time.Instant;

/** Opt-in only for providers using the platform SID table. Never store this proof across requests. */
public interface SessionSnapshotValidator {
    record State(Long id, Boolean revoked, Instant impersonationExpiresAt) {
        public boolean validAt(Instant now) {
            return id != null && !Boolean.TRUE.equals(revoked)
                    && (impersonationExpiresAt == null || impersonationExpiresAt.isAfter(now));
        }
    }

    boolean validateAndTouch(String token, State state);
}

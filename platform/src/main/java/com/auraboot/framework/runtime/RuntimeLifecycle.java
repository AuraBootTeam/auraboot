package com.auraboot.framework.runtime;

import java.time.Instant;
import java.util.Optional;

/** Process-local drain barrier. Reservations never replace a domain lease. */
public interface RuntimeLifecycle extends RuntimeAdmission {
    record Snapshot(long generation, boolean draining, int reserved, int active,
                    int unknown, Optional<Instant> oldestStartedAt, Instant observedAt) {
        public boolean drained() {
            return draining && reserved == 0 && active == 0 && unknown == 0;
        }
    }

    interface Reservation extends AutoCloseable {
        /** Recheck immediately after claim. False requires a domain handback or reconciliation. */
        boolean start();
        /** Retain the reservation across close until a domain reconciliation proves resolution. */
        void unknown();
        void resolve();
        @Override void close();
    }

    Optional<Reservation> reserve(Capability capability);
    /** Start a local operation that has no separate asynchronous claim. */
    default Optional<Reservation> begin(Capability capability) {
        var candidate = reserve(capability);
        if (candidate.isPresent() && !candidate.get().start()) {
            candidate.get().close();
            return Optional.empty();
        }
        return candidate;
    }

    Snapshot snapshot();
    void drain();
    void resume();
}

package com.auraboot.framework.runtime;

import java.time.Clock;
import java.time.Instant;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** One monitor orders reservation, activation and drain. No I/O under the monitor. */
public final class LocalRuntime implements RuntimeLifecycle {
    private enum Phase { RESERVED, ACTIVE, UNKNOWN, CLOSED }

    private final Clock clock;
    private final RuntimeIdentity identity;
    private final Instant validUntil;
    private final Set<Ticket> tickets = new HashSet<>();
    private boolean draining;
    private long generation = 1;

    public LocalRuntime() {
        this(Clock.systemUTC(), EnumSet.allOf(RuntimeIdentity.Role.class), Instant.MAX);
    }

    LocalRuntime(Clock clock, Set<RuntimeIdentity.Role> roles, Instant validUntil) {
        this.clock = Objects.requireNonNull(clock);
        this.validUntil = Objects.requireNonNull(validUntil);
        identity = new RuntimeIdentity(RuntimeIdentity.Topology.LOCAL, "local", UUID.randomUUID(), roles);
    }

    @Override public RuntimeIdentity identity() {
        return identity;
    }

    @Override public synchronized Set<Evidence> capabilities() {
        Set<Evidence> snapshot = new HashSet<>();
        for (Capability capability : Capability.values()) {
            if (identity.roles().contains(capability.role)) {
                snapshot.add(new Evidence(capability, "1", "local:" + capability.name(), generation, validUntil));
            }
        }
        return Set.copyOf(snapshot);
    }

    @Override public synchronized Decision evaluate(Capability capability, Intent intent) {
        Objects.requireNonNull(intent);
        Reason reason = Reason.ALLOWED;
        if (!identity.roles().contains(capability.role)) {
            reason = Reason.ROLE_DENIED;
        } else if (!clock.instant().isBefore(validUntil)) {
            reason = Reason.EXPIRED;
        } else if (draining && intent != Intent.MAINTAIN_OWNED) {
            reason = Reason.DRAINING;
        }
        return new Decision(reason, generation, validUntil);
    }

    @Override public synchronized Optional<Reservation> reserve(Capability capability) {
        if (!evaluate(capability, Intent.START_NEW).allowed()) return Optional.empty();
        Ticket ticket = new Ticket(capability, generation);
        tickets.add(ticket);
        return Optional.of(ticket);
    }

    @Override public synchronized void drain() {
        if (!draining) {
            draining = true;
            generation++;
        }
    }

    @Override public synchronized void resume() {
        if (draining) {
            if (!tickets.isEmpty()) throw new IllegalStateException("Outstanding runtime work");
            if (!clock.instant().isBefore(validUntil)) throw new IllegalStateException("Expired runtime");
            draining = false;
            generation++;
        }
    }

    @Override public synchronized Snapshot snapshot() {
        int reserved = 0;
        int active = 0;
        int unknown = 0;
        Instant oldest = null;
        for (Ticket ticket : tickets) {
            switch (ticket.phase) {
                case RESERVED -> reserved++;
                case ACTIVE -> {
                    active++;
                    if (oldest == null || ticket.startedAt.isBefore(oldest)) oldest = ticket.startedAt;
                }
                case UNKNOWN -> unknown++;
                case CLOSED -> throw new IllegalStateException("Closed reservation still tracked");
            }
        }
        return new Snapshot(generation, draining, reserved, active, unknown,
                Optional.ofNullable(oldest), clock.instant());
    }

    private final class Ticket implements Reservation {
        private final Capability capability;
        private final long issued;
        private Phase phase = Phase.RESERVED;
        private Instant startedAt;

        Ticket(Capability capability, long issued) {
            this.capability = capability;
            this.issued = issued;
        }

        @Override public boolean start() {
            synchronized (LocalRuntime.this) {
                if (phase != Phase.RESERVED || generation != issued
                        || !evaluate(capability, Intent.START_NEW).allowed()) return false;
                startedAt = clock.instant();
                phase = Phase.ACTIVE;
                return true;
            }
        }

        @Override public void unknown() {
            synchronized (LocalRuntime.this) {
                if (phase == Phase.CLOSED) throw new IllegalStateException("Reservation closed");
                phase = Phase.UNKNOWN;
            }
        }

        @Override public void resolve() {
            synchronized (LocalRuntime.this) {
                if (phase != Phase.UNKNOWN) throw new IllegalStateException("No unknown outcome");
                release();
            }
        }

        @Override public void close() {
            synchronized (LocalRuntime.this) {
                if (phase != Phase.UNKNOWN) release();
            }
        }

        private void release() {
            phase = Phase.CLOSED;
            tickets.remove(this);
        }
    }
}

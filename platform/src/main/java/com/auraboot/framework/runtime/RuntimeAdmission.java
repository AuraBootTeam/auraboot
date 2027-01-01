package com.auraboot.framework.runtime;

import java.time.Instant;
import java.util.Objects;

/** Local eligibility only. The domain must still validate ownership and authorization. */
public interface RuntimeAdmission {
    enum Intent { REGISTER, START_NEW, MAINTAIN_OWNED }
    enum Reason { ALLOWED, DRAINING, EXPIRED, ROLE_DENIED, UNSUPPORTED }
    enum Capability {
        ASYNC_TASK(RuntimeIdentity.Role.WORKER),
        OUTBOX(RuntimeIdentity.Role.WORKER),
        MESSAGE_CONSUMER(RuntimeIdentity.Role.WORKER),
        NOTIFICATION_STREAM(RuntimeIdentity.Role.REALTIME),
        SCHEDULER(RuntimeIdentity.Role.SCHEDULER),
        PLUGIN_BACKGROUND(RuntimeIdentity.Role.WORKER);

        public final RuntimeIdentity.Role role;
        Capability(RuntimeIdentity.Role role) {
            this.role = role;
        }
    }

    record Decision(Reason reason, long generation, Instant validUntil) {
        public Decision {
            Objects.requireNonNull(reason);
            Objects.requireNonNull(validUntil);
        }

        public boolean allowed() {
            return reason == Reason.ALLOWED;
        }
    }

    /** Evidence for a specific local entry, not an authorization to execute it. */
    record Evidence(Capability code, String contractVersion, String digest, long generation, Instant validUntil) {
        public Evidence {
            Objects.requireNonNull(code);
            Objects.requireNonNull(validUntil);
            if (contractVersion.isBlank() || digest.isBlank() || generation < 1) {
                throw new IllegalArgumentException("Invalid capability evidence");
            }
        }
    }

    RuntimeIdentity identity();
    java.util.Set<Evidence> capabilities();
    Decision evaluate(Capability capability, Intent intent);
}

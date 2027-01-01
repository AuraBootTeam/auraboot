package com.auraboot.framework.workbench.service;

import java.util.Objects;
import java.util.UUID;

/** Explicit host binding for the release worker only. Prepare before business
 * locks. Verify ownership on the writer transaction immediately before commit. */
@FunctionalInterface
public interface AnnouncementReleaseAdmission {
    Permit prepare();

    record Permit(long tenant, UUID incarnation, Runnable verify) {
        public Permit {
            if (tenant<=0) throw new IllegalArgumentException("Missing publication tenant");
            Objects.requireNonNull(incarnation);
            Objects.requireNonNull(verify);
        }
    }

    final class Denied extends IllegalStateException {
        public Denied(Throwable cause) { super("Release authority lost",cause); }
    }
}

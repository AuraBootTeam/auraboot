package com.auraboot.framework.runtime;

import java.util.Objects;
import java.util.Set;
import java.util.UUID;

/** Process identity. Roles never grant business permissions. */
public record RuntimeIdentity(Topology topology, String nodeId, UUID incarnation, Set<Role> roles) {
    public enum Topology { LOCAL, CLUSTER }
    public enum Role { API, WORKER, SCHEDULER, REALTIME }

    public RuntimeIdentity {
        Objects.requireNonNull(topology);
        Objects.requireNonNull(incarnation);
        roles = Set.copyOf(roles);
        if (nodeId.isBlank() || roles.isEmpty()) {
            throw new IllegalArgumentException("A runtime needs a node ID and roles");
        }
    }
}

package com.auraboot.framework.plugin.extension;

import java.util.List;
import java.util.Set;

/**
 * Host-owned current-actor record scope check for an already authorized business command.
 * Returns no row data and grants no function, generic model operation, read or write permit.
 * Model/action must be selected by trusted handler code; a payload PID is only an assertion.
 * Available during the invocation-authorizer callback and the original writable command
 * transaction. Never cache a capability or use a previous boolean as a later authorization.
 */
@FunctionalInterface
public interface RecordActionScopeAccessor {
    String SETTINGS_KEY = "__recordActionScopeAccessor";

    /** Exact current-tenant public PID, readability and read/update/delete action scope. */
    boolean permits(String modelCode, String recordPid, String action);

    /**
     * Read-only preflight for a proposed assignee of a record the caller can already read.
     * Requires a current tenant membership resolved by the host directory. Never authorizes
     * acting on behalf of the assignee. Check the assignee's own read scope again on acceptance.
     */
    default boolean canAssignReader(String modelCode, String recordPid, String userPid, Long memberId) {
        return false;
    }

    /** Optional bounded snapshot for filtering one read result. Never reuse it for subsequent operations. */
    interface BatchRead extends RecordActionScopeAccessor {
        Set<String> readablePids(String modelCode, List<String> recordPids);
    }
}

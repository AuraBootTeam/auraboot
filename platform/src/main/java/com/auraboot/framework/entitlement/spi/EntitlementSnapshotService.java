package com.auraboot.framework.entitlement.spi;

import java.util.Map;

public interface EntitlementSnapshotService {
    Map<String, Object> getSnapshot();

    /** Only a provider known to have no entitlements may skip initial discovery. */
    default boolean disabledAndEmpty() {
        return false;
    }
}

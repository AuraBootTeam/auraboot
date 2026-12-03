package com.auraboot.framework.plugin.extension;

import java.util.Map;

/** Tenant-bound lookup capability with no mutation operations. */
public interface RecordReadAccessor {
    Map<String,Object> getById(String modelCode, String recordId);
    DataPage queryPage(String modelCode, DataPageQuery query);

    /** Checks an aggregate parent using the caller's ordinary record read permission. */
    default boolean canReadInCallerScope(String modelCode, String recordId) {
        return false;
    }
}

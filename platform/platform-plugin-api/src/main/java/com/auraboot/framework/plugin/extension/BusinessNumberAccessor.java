package com.auraboot.framework.plugin.extension;

import java.time.Instant;

/**
 * Allocates a business number from a series declared in the current command's
 * {@code handlerParams.businessNumberRules}. Each named series has a configured
 * prefix, datePattern, format, zoneId, serialWidth, and reset period.
 * A series key identifies one counter across the platform database.
 * Commands using repeatable-read or serializable isolation should share a
 * constant concurrencyKey for the series so concurrent sends open fresh snapshots.
 */
public interface BusinessNumberAccessor {
    String SETTINGS_KEY = "__businessNumberAccessor";
    String RULES_HANDLER_PARAM = "businessNumberRules";

    /** Allocate and persist the document in the same command transaction. */
    String next(String series, Instant occurredAt);
}

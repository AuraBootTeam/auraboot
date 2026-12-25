package com.auraboot.framework.plugin.extension.integration;

/** Available only inside an authorized production order recovery command. */
public interface ManufacturingDeliveryRecovery {
    int replay(String orderPid, String eventId, String receiver, int expectedReplayCount, String reason);
}

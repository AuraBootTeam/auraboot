package com.auraboot.framework.plugin.extension.integration;

/**
 * Plugin-safe transactional entry point for the platform-owned reliable integration runtime.
 *
 * <p>Injected by type into plugin Spring/PF4J components. Calling {@link #enqueue} without an
 * active business transaction fails closed so an event can never commit independently of its
 * source fact.
 */
public interface ReliableIntegrationAccessor {

    void enqueue(IntegrationEventEnvelope envelope);

    /**
     * Resolve an optional integration from the current tenant's installation record, never
     * from globally loaded JARs. Only an absent installation returns false. Disabled, failed,
     * unknown states and lookup failures throw, so a selected integration cannot lose facts.
     * Must be called inside the event's transaction with the matching tenant context.
     */
    default boolean isPluginInstalled(long tenantId, String pluginId) {
        throw new UnsupportedOperationException("Tenant installation lookup is unavailable");
    }

    /** Insert once, or verify an exact immutable-envelope replay. Returns true only for a new row. */
    default boolean enqueueIdempotent(IntegrationEventEnvelope envelope) {
        throw new UnsupportedOperationException("Idempotent reliable enqueue is unavailable");
    }

    /** Read the exact MES application of a warehouse return already authorized by its owning command. */
    default ProductionReturnReceipt readProductionReturnReceipt(
            long tenantId, String returnId, String warehouseId, String eventId, int version) {
        throw new UnsupportedOperationException("Production return receipt lookup is unavailable");
    }

    record ProductionReturnReceipt(String transportState, java.time.Instant appliedAt, String appliedLines) {}

    /** Failed or replayed returns awaiting MES application. Callers must authorize each source record. */
    default java.util.List<ReturnDelivery> pendingReturnDeliveries(long tenantId, String warehouseId, String returnId) {
        throw new UnsupportedOperationException("Return delivery lookup is unavailable");
    }

    record ReturnDelivery(String returnId, String eventId, int version, String state, int replays) {}

    /** Read the authorized purchase receipt’s exact Procurement and Quality application evidence. */
    default java.util.List<PurchaseReceiptHandoff> readPurchaseReceiptHandoff(
            long tenantId, String receiptId, String warehouseId, int version, java.util.List<String> inspectionIds) {
        throw new UnsupportedOperationException("Purchase receipt handoff lookup is unavailable");
    }

    record PurchaseReceiptHandoff(String receiptTransportState, java.time.Instant procurementAppliedAt,
                                 java.time.Instant inspectionIntakeAppliedAt, String lineId, String inspectionId,
                                 String feedbackTransportState, java.time.Instant inventoryAppliedAt) {}
}

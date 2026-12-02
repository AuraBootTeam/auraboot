package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.auraboot.framework.plugin.extension.integration.ReliableEventConsumerExtension;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;
import java.util.Set;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Supplier;

/** Host-only authorization for the registered Inventory intake consumer, never request-selected. */
public final class InventoryOwnerCommandScope {
    static final String CONSUMER = "inventory.public-command-adapter.v1";
    static final String EVENT = "procurement.purchase-order.receipt-requested.v1";
    private static final String COMMAND = "inv:receive_source_receipt";
    private static final String REJECTED_RETURN_EVENT = "procurement.purchase-return.requested.v1";
    private static final String RETURN_COMMAND = "inv:receive_source_return";
    private static final String IMPLEMENTATION = "com.auraboot.plugins.inventory.ReliableInventoryEventConsumer";
    private static final Set<String> WRITES = Set.of("inv_inbound", "inv_inbound_line");
    private static final Set<String> READS = Set.of("inv_inbound", "inv_inbound_line", "inv_warehouse",
            "inv_warehouse_location", "prod_product", "pe_product");
    private static final Set<String> RETURN_READS = Set.of("inv_inbound", "inv_inbound_line", "inv_warehouse",
            "inv_outbound", "inv_outbound_line", "inv_lot", "pr_purchase_return", "pr_inventory_operation_request");
    private record Permit(long tenantId, String eventId, String command, Set<String> sourceLines, InventoryOwnerModelAuthority authority,
                          Map<String, InventoryOwnerModelAuthority.Binding> bindings) {}
    private static final ThreadLocal<Permit> CURRENT = new ThreadLocal<>();
    private InventoryOwnerCommandScope() {}

    static void consume(IntegrationEventEnvelope event, ReliableEventConsumerExtension consumer,
                        AuraPluginManager plugins, InventoryOwnerModelAuthority authority, Runnable work) {
        boolean rejectedReturn = REJECTED_RETURN_EVENT.equals(event.eventType())
                && event.payload().containsKey("rejectDispositionSupplierPid");
        if (!CONSUMER.equals(consumer.consumerCode()) || !EVENT.equals(event.eventType()) && !rejectedReturn) {
            if (CURRENT.get() != null)
                throw new SecurityException("Nested delivery cannot inherit Inventory owner authority");
            work.run();
            return;
        }
        if (plugins == null || authority == null || !IMPLEMENTATION.equals(consumer.getClass().getName())
                || plugins.observeLoadedArtifact(consumer.getClass())
                    .filter(artifact -> "com.auraboot.inventory".equals(artifact.pluginId())).isEmpty()
                || !plugins.isDiscoveredExtensionInstance(ReliableEventConsumerExtension.class, consumer))
            throw new SecurityException("Inventory intake consumer is not its registered started plugin");
        String command = rejectedReturn ? RETURN_COMMAND : COMMAND;
        Set<String> sourceTypes = rejectedReturn ? Set.of("procurement.purchase_return")
                : Set.of("procurement.purchase_receipt", "procurement.purchase_order");
        if (!"1.0".equals(event.schemaVersion()) || !"procurement".equals(event.source())
                || event.tenantId() <= 0 || !Long.valueOf(event.tenantId()).equals(MetaContext.getCurrentTenantId())
                || event.eventId() == null || event.eventId().isBlank()
                || !command.equals(event.payload().get("targetCommand"))
                || !sourceTypes.contains(event.payload().get("sourceType"))
                || event.payload().containsKey("tenantId") || CURRENT.get() != null)
            throw new SecurityException("Inventory intake envelope does not match its fixed owner contract");
        CURRENT.set(new Permit(event.tenantId(), event.eventId(), command, rejectedReturn ? sourceLines(event) : Set.of(),
                authority, new HashMap<>()));
        try { work.run(); } finally { CURRENT.remove(); }
    }

    /** Called by the host accessor only; this API cannot create an authorization permit. */
    public static <T> T access(long tenantId, String model, String operation, Supplier<T> work) {
        Permit permit = CURRENT.get();
        if (permit == null) return work.get();
        boolean read = "read".equals(operation);
        boolean returnIntake = RETURN_COMMAND.equals(permit.command());
        boolean allowed = model != null && (returnIntake ? switch (operation) {
            case "read" -> RETURN_READS.contains(model);
            case "create" -> Set.of("inv_outbound", "inv_outbound_line").contains(model);
            case "update" -> "inv_inbound_line".equals(model);
            default -> false;
        } : read ? READS.contains(model) : "create".equals(operation) && WRITES.contains(model));
        if (tenantId != permit.tenantId() || !Long.valueOf(tenantId).equals(MetaContext.getCurrentTenantId()) || !allowed)
            throw new SecurityException("Inventory owner intake access is outside its tenant/model/operation boundary");
        InventoryOwnerModelAuthority.Binding observed = resolve(permit, model, !read);
        InventoryOwnerModelAuthority.Binding approved = permit.bindings().putIfAbsent(model, observed);
        if (approved == null) approved = observed;
        InventoryOwnerModelAuthority.assertUnchanged(approved, observed);
        InventoryOwnerModelAuthority.Binding lease = approved;
        // The fixed row grade applies only to this approved model, never a null/global target.
        return MetaContext.runWithCommandPermitPlan("ALL", null, model, null,
                () -> MetaContext.runWithAuthorizedCommandCode(permit.command(), () -> {
                    T result = work.get();
                    InventoryOwnerModelAuthority.assertUnchanged(lease, resolve(permit, model, !read));
                    return result;
                }));
    }

    public static boolean active() { return CURRENT.get() != null; }

    public static void requireAllowedIntakeUpdate(long tenant, String model, String id, Map<String, Object> changes) {
        var permit = CURRENT.get();
        if (permit == null || !RETURN_COMMAND.equals(permit.command())) return;
        if (tenant != permit.tenantId() || !"inv_inbound_line".equals(model) || !permit.sourceLines().contains(id)
                || !Set.of("_expectedVersion", "inv_in_line_return_requested_qty", "inv_in_line_iqc_return_requested_qty")
                    .equals(changes.keySet())) throw new SecurityException("Inventory intake cannot edit another rejected receipt line");
    }

    private static InventoryOwnerModelAuthority.Binding resolve(Permit permit, String model, boolean write) {
        return RETURN_COMMAND.equals(permit.command()) && model.startsWith("pr_")
                ? permit.authority().resolveRejectedReturn(permit.tenantId(), model, write)
                : permit.authority().resolve(permit.tenantId(), model, write);
    }

    private static Set<String> sourceLines(IntegrationEventEnvelope event) {
        if (!(event.payload().get("lines") instanceof java.util.List<?> lines) || lines.isEmpty() || lines.size() > 1000)
            throw new SecurityException("Rejected return requires explicit original receipt lines");
        var ids = new java.util.HashSet<String>();
        for (Object line : lines) {
            if (!(line instanceof Map<?, ?> values) || !(values.get("sourceReceiptLineId") instanceof String id)
                    || id.isBlank() || id.length() > 128 || !ids.add(id))
                throw new SecurityException("Rejected return requires distinct original receipt lines");
        }
        return Set.copyOf(ids);
    }
}

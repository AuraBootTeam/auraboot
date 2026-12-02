package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.auraboot.framework.plugin.extension.integration.ReliableEventConsumerExtension;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;

import java.math.BigDecimal;
import java.util.Map;
import java.util.Objects;

/** Ties a procurement return acknowledgement to an exact, already posted Inventory outbound. */
public final class RejectedPurchaseReturnDeliveryScope {
    private static final String CONSUMER = "procurement.rejected-purchase-return-posted.v1";
    private static final String EVENT = "inventory.purchase-return.posted.v1";
    private static final String SOURCE = "pr_purchase_return";
    private static final String REQUEST = "pr_inventory_operation_request";
    private static final String OUTBOUND = "inv_outbound";
    private static final String OWNER = "pr:consume_rejected_purchase_return_posted";
    private static final String HANDLER = "com.auraboot.plugins.procurement.ReliableRejectedPurchaseReturnConsumer";

    private record Permit(IntegrationEventEnvelope event, InventoryOwnerModelAuthority models) {}
    private static final ThreadLocal<Permit> CURRENT = new ThreadLocal<>();

    private RejectedPurchaseReturnDeliveryScope() {}

    static void consume(IntegrationEventEnvelope event, ReliableEventConsumerExtension consumer,
                        AuraPluginManager plugins, InventoryOwnerModelAuthority authority, Runnable delivery) {
        if (!CONSUMER.equals(consumer.consumerCode())) {
            if (active()) throw denied();
            delivery.run();
            return;
        }
        if (active() || InventoryOwnerCommandScope.active() || ProcurementReceiptCommandScope.active()
                || InventoryIncomingInspectionScope.active() || plugins == null || authority == null
                || !HANDLER.equals(consumer.getClass().getName()) || !EVENT.equals(event.eventType())
                || !"inventory".equals(event.source()) || event.tenantId() <= 0
                || !Long.valueOf(event.tenantId()).equals(MetaContext.getCurrentTenantId())
                || plugins.observeLoadedArtifact(consumer.getClass())
                    .filter(artifact -> "com.auraboot.procurement".equals(artifact.pluginId())).isEmpty()
                || !plugins.isDiscoveredExtensionInstance(ReliableEventConsumerExtension.class, consumer)) throw denied();
        CURRENT.set(new Permit(event, authority));
        try {
            delivery.run();
        } finally {
            CURRENT.remove();
        }
    }

    public static boolean active() {
        return CURRENT.get() != null;
    }

    public static Map<String, Object> read(long tenant, String model, String id, DynamicDataService data) {
        var permit = require(tenant);
        assertPosted(permit, data);
        String sourceId = identity(permit.event().payload().get("returnPid"));
        if (SOURCE.equals(model) && sourceId.equals(id)) return readRecord(permit, data, SOURCE, id);
        if (REQUEST.equals(model)) {
            var source = readRecord(permit, data, SOURCE, sourceId);
            if (id.equals(identity(source.get("pr_inventory_request_id")))) return readRecord(permit, data, REQUEST, id);
        }
        throw denied();
    }

    public static boolean compareAndSet(long tenant, String model, String id, String field, Object expected,
                                        Map<String, Object> changes, DynamicDataService data) {
        var permit = require(tenant);
        var payload = permit.event().payload();
        String outboundId = identity(payload.get("outboundPid"));
        if (!SOURCE.equals(model) || !identity(payload.get("returnPid")).equals(id)
                || !"row_version".equals(field)
                || !Map.of("pr_pr_status", "confirmed", "pr_pr_inventory_outbound_pid", outboundId).equals(changes)) throw denied();
        var source = read(tenant, model, id, data);
        if (!"approved".equals(source.get("pr_pr_status")) || !"iqc_reject".equals(source.get("pr_pr_disposition"))
                || source.get("pr_pr_inventory_outbound_pid") != null || version(expected) != version(source.get("row_version"))
                || !Objects.equals(payload.get("intentHash"), source.get("pr_inventory_request_hash"))
                || !Objects.equals(payload.get("supplierPid"), source.get("pr_pr_supplier_id"))
                || !Objects.equals(payload.get("warehousePid"), source.get("pr_pr_warehouse_id"))) throw denied();
        String requestPid = identity(source.get("pr_inventory_request_id"));
        var request = readRecord(permit, data, REQUEST, requestPid);
        if (!Objects.equals(payload.get("requestEventId"), request.get("pr_ior_event_id"))
                || !Objects.equals(payload.get("intentHash"), request.get("pr_ior_intent_hash"))
                || !id.equals(request.get("pr_ior_source_id")) || !SOURCE.equals(request.get("pr_ior_source_model"))
                || !"purchase_return".equals(request.get("pr_ior_operation")) || !"enqueued".equals(request.get("pr_ior_status")))
            throw denied();

        var approved = permit.models().resolveRejectedReturn(tenant, model, true);
        return MetaContext.runWithCommandPermitPlan("ALL", version(expected), model, id,
                () -> MetaContext.runWithAuthorizedCommandCode(OWNER, () -> {
                    boolean result = data.compareAndSet(model, id, field, expected, Map.copyOf(changes));
                    InventoryOwnerModelAuthority.assertUnchanged(approved, permit.models().resolveRejectedReturn(tenant, model, true));
                    return result;
                }));
    }

    private static void assertPosted(Permit permit, DynamicDataService data) {
        var payload = permit.event().payload();
        var outbound = readRecord(permit, data, OUTBOUND, identity(payload.get("outboundPid")));
        if (!"confirmed".equals(outbound.get("inv_out_status")) || !"return_out".equals(outbound.get("inv_out_type"))
                || !"procurement.purchase_return".equals(outbound.get("inv_out_source_type"))
                || !identity(payload.get("returnPid")).equals(outbound.get("inv_out_source_pid"))
                || !identity(payload.get("returnNo")).equals(outbound.get("inv_out_source_no"))
                || !identity(payload.get("requestEventId")).equals(outbound.get("inv_out_iqc_return_request"))
                || !identity(payload.get("intentHash")).equals(outbound.get("inv_out_iqc_return_request_hash"))
                || version(payload.get("requestVersion")) != version(outbound.get("inv_out_iqc_return_request_version"))
                || !identity(payload.get("warehousePid")).equals(outbound.get("inv_out_warehouse_id"))
                || !identity(payload.get("supplierPid")).equals(outbound.get("inv_out_iqc_return_supplier_pid"))) throw denied();
    }

    private static Map<String, Object> readRecord(Permit permit, DynamicDataService data, String model, String id) {
        long tenant = permit.event().tenantId();
        var approved = permit.models().resolveRejectedReturn(tenant, model, false);
        return MetaContext.runWithCommandPermitPlan("ALL", null, model, id, () -> {
            var result = data.getByIdForProcessing(model, id);
            InventoryOwnerModelAuthority.assertUnchanged(approved, permit.models().resolveRejectedReturn(tenant, model, false));
            if (result == null || !id.equals(result.get("pid")) || number(result.get("tenant_id")).longValueExact() != tenant) throw denied();
            return result;
        });
    }

    private static Permit require(long tenant) {
        var permit = CURRENT.get();
        if (permit == null || permit.event().tenantId() != tenant || !Long.valueOf(tenant).equals(MetaContext.getCurrentTenantId()))
            throw denied();
        return permit;
    }

    private static long version(Object value) {
        int number = number(value).intValueExact();
        if (number < 0) throw denied();
        return number;
    }

    private static BigDecimal number(Object value) {
        if (!(value instanceof Number number)) throw denied();
        return new BigDecimal(number.toString());
    }

    private static String identity(Object value) {
        if (!(value instanceof String identity) || identity.isBlank() || identity.length() > 128) throw denied();
        return identity;
    }

    public static SecurityException denied() {
        return new SecurityException("Rejected supplier return acknowledgement is outside the approved posted outbound");
    }
}

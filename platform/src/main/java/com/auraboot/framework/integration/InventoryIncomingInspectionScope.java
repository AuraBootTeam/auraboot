package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.auraboot.framework.plugin.extension.integration.ReliableEventConsumerExtension;
import com.auraboot.framework.plugin.pf4j.AuraPluginManager;

import java.math.BigDecimal;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/** One Inventory receipt line may receive the exact Quality decision for its posted inspection. */
public final class InventoryIncomingInspectionScope {
    static final String CONSUMER = "inventory.incoming-inspection-result.v1";
    static final String EVENT = "quality.incoming-inspection.completed.v1";
    static final String COMMAND = "inv:apply_incoming_inspection";
    private static final String MODEL = "inv_inbound_line";
    private static final String IMPLEMENTATION = "com.auraboot.plugins.inventory.IncomingInspectionResultConsumer";
    private static final Set<String> REQUIRED = Set.of("inv_in_line_iqc_status", "inv_in_line_iqc_accepted_qty",
            "inv_in_line_iqc_rejected_qty", "inv_in_line_iqc_decision_pid");
    private static final Set<String> WRITES = Set.of("inv_in_line_iqc_status", "inv_in_line_iqc_accepted_qty",
            "inv_in_line_iqc_rejected_qty", "inv_in_line_iqc_decision_pid", "inv_in_line_iqc_accepted_lots");

    private record Permit(IntegrationEventEnvelope event, String receipt, String line, String decision,
                          InventoryOwnerModelAuthority authority, Map<String, InventoryOwnerModelAuthority.Binding> bindings) {}
    private static final ThreadLocal<Permit> CURRENT = new ThreadLocal<>();

    private InventoryIncomingInspectionScope() {}

    static void consume(IntegrationEventEnvelope event, ReliableEventConsumerExtension consumer,
                        AuraPluginManager plugins, InventoryOwnerModelAuthority authority, Runnable delivery) {
        if (!CONSUMER.equals(consumer.consumerCode())) {
            if (active()) throw denied();
            delivery.run();
            return;
        }
        if (active() || InventoryOwnerCommandScope.active() || ProcurementReceiptCommandScope.active()
                || plugins == null || authority == null || !IMPLEMENTATION.equals(consumer.getClass().getName())
                || !EVENT.equals(event.eventType()) || !"quality".equals(event.source())
                || event.tenantId() <= 0 || !Long.valueOf(event.tenantId()).equals(MetaContext.getCurrentTenantId())
                || plugins.observeLoadedArtifact(consumer.getClass())
                        .filter(artifact -> "com.auraboot.inventory".equals(artifact.pluginId())).isEmpty()
                || !plugins.isDiscoveredExtensionInstance(ReliableEventConsumerExtension.class, consumer)) throw denied();
        String receipt = identity(event.payload().get("inventoryReceiptPid"));
        String line = identity(event.payload().get("inventoryReceiptLinePid"));
        String decision = identity(event.payload().get("inspectionPid"));
        CURRENT.set(new Permit(event, receipt, line, decision, authority, new HashMap<>()));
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
        Permit permit = require(tenant);
        boolean matches = switch (model) {
            case "inv_inbound" -> permit.receipt().equals(id);
            case MODEL -> permit.line().equals(id);
            case "qc_iqc_order" -> permit.decision().equals(id);
            case "inv_lot" -> lotBelongsToLine(permit, id, data);
            default -> false;
        };
        if (!matches) throw denied();
        return readRecord(permit, model, id, data);
    }

    public static boolean compareAndSet(long tenant, String model, String id, String comparison,
            Object expected, Map<String, Object> patch, DynamicDataService data) {
        Permit permit = require(tenant);
        if (!MODEL.equals(model) || !permit.line().equals(id) || !"row_version".equals(comparison)
                || patch == null || !patch.keySet().containsAll(REQUIRED) || !WRITES.containsAll(patch.keySet())
                || !permit.decision().equals(patch.get("inv_in_line_iqc_decision_pid"))) throw denied();
        var payload = permit.event().payload();
        if (!(patch.get("inv_in_line_iqc_status") instanceof String result)
                || !Set.of("pass", "fail", "conditional_accept").contains(result)
                || !result.equals(payload.get("result"))
                || !equalNumber(patch.get("inv_in_line_iqc_accepted_qty"), payload.get("acceptedQty"))
                || !equalNumber(patch.get("inv_in_line_iqc_rejected_qty"), payload.get("rejectedQty"))) throw denied();
        if (patch.containsKey("inv_in_line_iqc_accepted_lots")) {
            Object value = patch.get("inv_in_line_iqc_accepted_lots");
            if (!(value instanceof String lots) || lots.isBlank()
                    || Arrays.stream(lots.split(",", -1)).anyMatch(lot -> !lotBelongsToLine(permit, lot, data))) throw denied();
        }
        long version = rowVersion(expected);
        Map<String, Object> current = readRecord(permit, MODEL, id, data);
        if (current == null || !permit.receipt().equals(current.get("inv_in_line_receipt_id"))
                || !"pending".equals(current.get("inv_in_line_iqc_status"))
                || current.get("inv_in_line_iqc_decision_pid") != null
                || version != rowVersion(current.get("row_version"))) throw denied();
        var approved = binding(permit, model, true);
        return MetaContext.runWithCommandPermitPlan("ALL", version, model, id,
                () -> MetaContext.runWithAuthorizedCommandCode(COMMAND, () -> {
                    boolean updated = data.compareAndSet(model, id, comparison, expected, Map.copyOf(patch));
                    InventoryOwnerModelAuthority.assertUnchanged(approved, binding(permit, model, true));
                    return updated;
                }));
    }

    private static boolean lotBelongsToLine(Permit permit, String lot, DynamicDataService data) {
        identity(lot);
        Map<String, Object> line = readRecord(permit, MODEL, permit.line(), data);
        return line != null && permit.receipt().equals(line.get("inv_in_line_receipt_id"))
                && line.get("inv_in_line_lot_id") instanceof String stockLots
                && Arrays.asList(stockLots.split(",", -1)).contains(lot);
    }

    private static Map<String, Object> readRecord(Permit permit, String model, String id, DynamicDataService data) {
        var approved = binding(permit, model, false);
        Map<String, Object> row = MetaContext.runWithCommandPermitPlan("ALL", null, model, id,
                () -> data.getById(model, id));
        InventoryOwnerModelAuthority.assertUnchanged(approved, binding(permit, model, false));
        if (row != null && (!id.equals(row.get("pid"))
                || !equalNumber(permit.event().tenantId(), row.get("tenant_id")))) throw denied();
        return row;
    }

    private static InventoryOwnerModelAuthority.Binding binding(Permit permit, String model, boolean write) {
        var observed = permit.authority().resolveIncomingInspection(permit.event().tenantId(), model, write);
        var approved = permit.bindings().putIfAbsent(model, observed);
        if (approved != null) InventoryOwnerModelAuthority.assertUnchanged(approved, observed);
        return observed;
    }

    private static Permit require(long tenant) {
        Permit permit = CURRENT.get();
        if (permit == null || permit.event().tenantId() != tenant
                || !Long.valueOf(tenant).equals(MetaContext.getCurrentTenantId())) throw denied();
        return permit;
    }

    private static String identity(Object value) {
        if (!(value instanceof String id) || id.isBlank() || id.length() > 32) throw denied();
        return id;
    }

    private static long rowVersion(Object value) {
        if (!(value instanceof Number)) throw denied();
        try {
            long version = new BigDecimal(value.toString()).longValueExact();
            if (version < 0) throw denied();
            return version;
        } catch (ArithmeticException | NumberFormatException invalid) {
            throw denied();
        }
    }

    private static boolean equalNumber(Object left, Object right) {
        if (left == null || right == null) return false;
        try {
            return new BigDecimal(left.toString()).compareTo(new BigDecimal(right.toString())) == 0;
        } catch (NumberFormatException invalid) {
            return false;
        }
    }

    public static SecurityException denied() {
        return new SecurityException("Incoming inspection access is outside its exact Inventory receipt line");
    }
}

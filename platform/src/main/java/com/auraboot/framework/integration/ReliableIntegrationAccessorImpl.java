package com.auraboot.framework.integration;

import com.auraboot.framework.meta.constant.OutboxStatus;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.mapper.PluginRecordMapper;
import com.auraboot.framework.meta.entity.OutboxEvent;
import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.auraboot.framework.plugin.extension.integration.ReliableIntegrationAccessor;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionSynchronization;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/** Platform-owned transactional outbox bridge exposed to plugins by type. */
@Service
public class ReliableIntegrationAccessorImpl implements ReliableIntegrationAccessor {

    private static final int DEFAULT_MAX_RETRIES = 10;

    private final OutboxEventMapper outboxEventMapper;
    private final ObjectMapper objectMapper;
    private final ReliableIntegrationMetrics metrics;
    private final InventoryReceiptEnqueueProvenance provenance;
    private final ApplicationEventPublisher events;
    private final PluginRecordMapper plugins;

    @Autowired
    public ReliableIntegrationAccessorImpl(OutboxEventMapper outboxEventMapper, ObjectMapper objectMapper,
                                           ReliableIntegrationMetrics metrics, InventoryReceiptEnqueueProvenance provenance,
                                           ApplicationEventPublisher events,
                                           PluginRecordMapper plugins) {
        this.outboxEventMapper = outboxEventMapper; this.objectMapper = objectMapper;
        this.metrics = metrics; this.provenance = provenance;
        this.events = java.util.Objects.requireNonNull(events);
        this.plugins = java.util.Objects.requireNonNull(plugins);
    }

    /** Retained for existing isolated enqueue fixtures that never query installations. */
    public ReliableIntegrationAccessorImpl(OutboxEventMapper outboxEventMapper, ObjectMapper objectMapper,
                                           ReliableIntegrationMetrics metrics, InventoryReceiptEnqueueProvenance provenance,
                                           ApplicationEventPublisher events) {
        this.outboxEventMapper = outboxEventMapper; this.objectMapper = objectMapper;
        this.metrics = metrics; this.provenance = provenance;
        this.events = java.util.Objects.requireNonNull(events); this.plugins = null;
    }

    @Override
    public boolean isPluginInstalled(long tenantId, String pluginId) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()
                || tenantId <= 0 || !Long.valueOf(tenantId).equals(
                    MetaContext.getCurrentTenantId())) {
            throw new SecurityException("Installation lookup requires the event transaction and tenant");
        }
        if (plugins == null || pluginId == null || pluginId.isBlank()) {
            throw new IllegalStateException("Tenant installation lookup is unavailable or invalid");
        }
        var plugin = plugins.findIntegrationIdentity(tenantId, pluginId);
        if (plugin == null) return false;
        if (!Long.valueOf(tenantId).equals(plugin.getTenantId())
                || !pluginId.equals(plugin.getPluginId())) {
            throw new SecurityException("Installation lookup returned another tenant or plugin");
        }
        if (Boolean.TRUE.equals(plugin.getDeletedFlag())
                || !java.util.Set.of("installed", "enabled").contains(plugin.getStatus() == null ? "" : plugin.getStatus())) {
            throw new IllegalStateException("Selected integration is not available: " + pluginId);
        }
        return true;
    }

    @Override
    public ProductionReturnReceipt readProductionReturnReceipt(
            long tenantId, String returnId, String warehouseId, String eventId, int version) {
        requireReceiptReadTransaction(tenantId);
        if (!publicReference(returnId) || !publicReference(warehouseId) || !publicReference(eventId) || version <= 0) {
            throw new IllegalArgumentException("Production return receipt identity is incomplete");
        }
        return outboxEventMapper.readProductionReturnReceipt(tenantId, returnId, warehouseId, eventId, version);
    }

    @Override
    public List<ReturnDelivery> pendingReturnDeliveries(long tenantId, String warehouseId, String returnId) {
        requireReceiptReadTransaction(tenantId);
        if (!publicReference(warehouseId) || (returnId != null && !publicReference(returnId))) {
            throw new IllegalArgumentException("Invalid return delivery scope");
        }
        return outboxEventMapper.pendingReturnDeliveries(tenantId, warehouseId, returnId);
    }

    @Override
    public List<PurchaseReceiptHandoff> readPurchaseReceiptHandoff(
            long tenantId, String receiptId, String warehouseId, int version, List<String> inspectionIds) {
        requireReceiptReadTransaction(tenantId);
        if (!publicReference(receiptId) || !publicReference(warehouseId) || version <= 0
                || inspectionIds == null || inspectionIds.size() > 4096
                || !inspectionIds.stream().allMatch(ReliableIntegrationAccessorImpl::publicReference)) {
            throw new IllegalArgumentException("Purchase receipt identity is incomplete");
        }
        String eventSeed = "inventory.receipt.confirmed.v1:" + tenantId + ":" + receiptId + ":" + version;
        String eventId = UUID.nameUUIDFromBytes(eventSeed.getBytes(StandardCharsets.UTF_8)).toString();
        var feedbackEventIds = inspectionIds.stream().distinct().map(id -> {
            String seed = "quality.incoming-inspection.completed.v1:" + tenantId + ":" + id;
            return UUID.nameUUIDFromBytes(seed.getBytes(StandardCharsets.UTF_8)).toString();
        }).toList();
        return outboxEventMapper.readPurchaseReceiptHandoff(tenantId, receiptId, warehouseId, eventId, version,
                feedbackEventIds);
    }

    private static void requireReceiptReadTransaction(long tenantId) {
        if (tenantId <= 0 || !Long.valueOf(tenantId).equals(MetaContext.getCurrentTenantId())
                || !TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new SecurityException("Receipt lookup requires the current tenant transaction");
        }
    }

    private static boolean publicReference(String value) {
        return value != null && value.matches("[A-Za-z0-9_-]{1,80}");
    }

    @Override
    public void enqueue(IntegrationEventEnvelope envelope) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("Reliable integration events require an active business transaction");
        }
        envelope = prepareProvenance(envelope);
        OutboxEvent event = toEvent(envelope);
        outboxEventMapper.insertEnvelope(event);
        recordEnqueuedAfterCommit();
        events.publishEvent(new ReliableOutboxReady());
    }

    @Override
    public boolean enqueueIdempotent(IntegrationEventEnvelope envelope) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("Reliable integration events require an active business transaction");
        }
        envelope = prepareProvenance(envelope);
        OutboxEvent event = toEvent(envelope);
        int inserted = outboxEventMapper.insertEnvelopeIfAbsent(event);
        if (inserted == 1) {
            recordEnqueuedAfterCommit();
            events.publishEvent(new ReliableOutboxReady());
            return true;
        }
        if (inserted != 0 || outboxEventMapper.countMatchingEnvelope(event) != 1) {
            throw new IllegalArgumentException("RELIABLE_ENVELOPE_CONFLICT");
        }
        return false;
    }

    OutboxEvent strictEvent(IntegrationEventEnvelope envelope) {
        return toEvent(prepareProvenance(envelope));
    }

    private IntegrationEventEnvelope prepareProvenance(IntegrationEventEnvelope envelope) {
        InventoryReceiptEnqueueProvenance.rejectReservedHeaders(envelope);
        if (!InventoryReceiptEnqueueProvenance.EVENT.equals(envelope.eventType())) return envelope;
        if (provenance == null) throw new SecurityException("Inventory posted receipt host provenance is unavailable");
        return provenance.stamp(envelope);
    }

    private OutboxEvent toEvent(IntegrationEventEnvelope envelope) {
        OutboxEvent event = new OutboxEvent();
        event.setTenantId(envelope.tenantId());
        event.setEventId(envelope.eventId());
        event.setEventType(envelope.eventType());
        if (InventoryReceiptEnqueueProvenance.EVENT.equals(envelope.eventType()))
            event.setCommandCode(InventoryReceiptEnqueueProvenance.stampedProducerCommand(envelope));
        event.setSchemaVersion(envelope.schemaVersion());
        event.setEventSource(envelope.source());
        event.setSubject(envelope.subject());
        event.setOccurredAt(envelope.occurredAt());
        event.setCorrelationId(envelope.correlationId());
        event.setCausationId(envelope.causationId());
        event.setOrderingKey(envelope.orderingKey());
        event.setEventSequence(envelope.sequence());
        event.setPayload(json(envelope.payload()));
        event.setHeaders(json(envelope.headers()));
        event.setStatus(OutboxStatus.PENDING.name().toLowerCase(Locale.ROOT));
        event.setRetryCount(0);
        event.setMaxRetries(DEFAULT_MAX_RETRIES);
        event.setNextRetryAt(Instant.now());
        event.setCreatedAt(Instant.now());
        event.setReplayCount(0);
        return event;
    }

    private void recordEnqueuedAfterCommit() {
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                metrics.record("enqueued");
            }
        });
    }

    private String json(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("Reliable integration envelope is not JSON serializable", e);
        }
    }
}

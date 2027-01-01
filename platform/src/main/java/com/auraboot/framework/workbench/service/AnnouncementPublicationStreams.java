package com.auraboot.framework.workbench.service;

import com.auraboot.framework.integration.ReviewedOutboxDelivery;
import com.auraboot.framework.integration.StrictOutboxPublisher;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;

import java.util.List;
import java.util.Objects;
import java.util.function.LongPredicate;

import static com.auraboot.framework.workbench.service.AnnouncementDeliveryConsumer.*;
import static com.auraboot.framework.workbench.service.AnnouncementReleaseService.RELEASED_EVENT;

/**
 * Explicit host binding for new publications only. No automatic activation. Once installed,
 * an unapproved release fails closed. Pre-cutover batches and reminders retain their own path.
 */
public final class AnnouncementPublicationStreams {
    private static final String PREFIX = "ab-strict/v1/announcement/";
    private static final String SOURCE = "auraboot.announcement";
    private static final List<String> TYPES = List.of(RELEASED_EVENT, EXPAND, DELIVER, ACK);
    private final StrictOutboxPublisher publisher;
    private final LongPredicate approved;

    public AnnouncementPublicationStreams(StrictOutboxPublisher publisher, LongPredicate approved) {
        this.publisher = Objects.requireNonNull(publisher);
        this.approved = Objects.requireNonNull(approved);
    }

    public ReviewedOutboxDelivery.Contract contract(long tenant) {
        if (!approved.test(tenant)) throw new IllegalArgumentException("Unapproved publication tenant");
        return new ReviewedOutboxDelivery.Contract(tenant, SOURCE, TYPES,
                List.of("core.announcement.delivery.v1"), PREFIX);
    }

    private void requireApproved(long tenant, String type) {
        if (!approved.test(tenant) || !TYPES.contains(type))
            throw new IllegalArgumentException("Unapproved publication contract");
    }

    private String key(IntegrationEventEnvelope event) {
        requireApproved(event.tenantId(), event.eventType());
        var payload = event.payload();
        if (!SOURCE.equals(event.source()) || !event.subject().equals(payload.get("versionPid"))
                || !(payload.get("batchPid") instanceof String batch) || !batch.matches("[A-Za-z0-9_-]{1,64}")
                || !batch.equals(event.correlationId()))
            throw new SecurityException("Invalid announcement stream identity");
        // Expansion pages share one stream. A failed notification must not block another
        // recipient or the independent acknowledgement projection.
        if (RELEASED_EVENT.equals(event.eventType())) {
            if (!batch.equals(event.eventId()) || payload.containsKey("after") || event.causationId()!=null)
                throw new SecurityException("Invalid publication root");
            return PREFIX + batch + "/expand";
        }
        if (EXPAND.equals(event.eventType())) {
            if (!(payload.get("after") instanceof String cursor) || !cursor.matches("[A-Za-z0-9_-]{1,36}")
                    || !event.eventId().equals("expand:" + batch + ":" + cursor))
                throw new SecurityException("Invalid expansion cursor");
            return PREFIX + batch + "/expand";
        }
        if (!(payload.get("userPid") instanceof String user) || !user.matches("[A-Za-z0-9_-]{1,36}"))
            throw new SecurityException("Missing announcement recipient");
        String expected = (ACK.equals(event.eventType()) ? "ack:" : "") + batch + ":" + user;
        if (!expected.equals(event.eventId())) throw new SecurityException("Wrong recipient event ID");
        return PREFIX + batch + (ACK.equals(event.eventType()) ? "/ack/" : "/notify/") + user;
    }

    void verify(IntegrationEventEnvelope event) {
        if (!key(event).equals(event.orderingKey())) throw new SecurityException("Wrong announcement stream");
    }

    void append(IntegrationEventEnvelope event) {
        var strict = new IntegrationEventEnvelope(event.schemaVersion(), event.eventId(), event.eventType(),
                event.source(), event.subject(), event.occurredAt(), event.tenantId(), event.correlationId(),
                event.causationId(), key(event), 0, event.payload(), event.headers());
        publisher.append(strict, StrictOutboxPublisher.Mode.LOCAL);
    }
}

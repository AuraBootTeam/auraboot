package com.auraboot.framework.event;

import com.auraboot.framework.common.util.UniqueIdGenerator;
import lombok.Getter;
import org.springframework.context.ApplicationEvent;

import java.time.Instant;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/**
 * Unified base class for all domain events in AuraBoot.
 *
 * Extends Spring ApplicationEvent so all existing @EventListener / @TransactionalEventListener
 * consumers continue to work without changes. Adds eventId (ULID), eventType, tenantId,
 * and optional model/record context.
 *
 * @since 6.0.0
 */
public abstract class AuraEvent extends ApplicationEvent {

    @Getter
    private final String eventId;
    @Getter
    private final String eventType;
    @Getter
    private final Long tenantId;
    @Getter
    private final String modelCode;
    @Getter
    private final String recordId;
    @Getter
    private final Map<String, Object> payload;
    @Getter
    private final Instant occurredAt;

    private final Map<String, Object> mutableMetadata;

    protected AuraEvent(Long tenantId, String eventType,
                        String modelCode, String recordId,
                        Map<String, Object> payload) {
        this(UniqueIdGenerator.generate(), Instant.now(), tenantId, eventType, modelCode, recordId, payload);
    }

    /** Preserve the publisher's identity and time across transport redelivery. */
    protected AuraEvent(String eventId, Instant occurredAt, Long tenantId, String eventType,
                        String modelCode, String recordId, Map<String, Object> payload) {
        super("AuraEventBus");
        this.eventId = Objects.requireNonNull(eventId);
        this.eventType = eventType;
        this.tenantId = tenantId;
        this.modelCode = modelCode;
        this.recordId = recordId;
        if (payload == null) {
            this.payload = Map.of();
        } else {
            // Preserve explicit null values in an independent, shallow, immutable snapshot.
            var snapshot = new HashMap<>(payload);
            snapshot.keySet().forEach(key -> Objects.requireNonNull(key, "Payload key must not be null"));
            this.payload = Collections.unmodifiableMap(snapshot);
        }
        this.occurredAt = Objects.requireNonNull(occurredAt);
        this.mutableMetadata = new HashMap<>();
    }

    /**
     * Add metadata before publishing. Should only be called during event construction,
     * not after the event has been published.
     */
    public void addMetadata(String key, Object value) {
        this.mutableMetadata.put(key, value);
    }

    /**
     * Returns an unmodifiable view of the metadata map.
     * Prevents listeners from modifying metadata after event publication.
     */
    public Map<String, Object> getMetadata() {
        return Collections.unmodifiableMap(mutableMetadata);
    }
}

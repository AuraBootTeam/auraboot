package com.auraboot.framework.event.transport;

import com.auraboot.framework.infrastructure.mq.redis.RedisStreamSubscription;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.auraboot.framework.event.AuraEvent;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.connection.stream.StringRecord;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Consumer;

/**
 * Redis Streams-based event transport.
 * <p>
 * Uses XADD/XREADGROUP for durable, competing-consumer delivery.
 * Requires Spring Data Redis on the classpath and a running Redis instance.
 */
@Slf4j
public class RedisStreamTransport implements EventBusTransport {

    private final StringRedisTemplate redisTemplate;
    private final ObjectMapper objectMapper;
    private final List<RedisStreamSubscription> listeners = new ArrayList<>();
    private boolean stopped;

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record Envelope(String eventId, Instant occurredAt, Long tenantId, String eventType,
                            String modelCode, String recordId, Map<String,Object> payload, Map<String,Object> metadata) {}

    private static final class ReceivedEvent extends AuraEvent {
        ReceivedEvent(Envelope envelope) {
            super(envelope.eventId(), envelope.occurredAt(), envelope.tenantId(),
                    Objects.requireNonNull(envelope.eventType()), envelope.modelCode(), envelope.recordId(), envelope.payload());
            if (envelope.eventId().isBlank() || envelope.eventType().isBlank()) {
                throw new IllegalArgumentException("Invalid event envelope");
            }
            if (envelope.metadata() != null) envelope.metadata().forEach(this::addMetadata);
        }
    }

    public RedisStreamTransport(StringRedisTemplate redisTemplate, ObjectMapper objectMapper) {
        this.redisTemplate = redisTemplate;
        this.objectMapper = objectMapper;
    }

    @Override
    public void send(String topic, AuraEvent event) {
        try {
            String payload = objectMapper.writeValueAsString(event);
            StringRecord record = StringRecord.of(
                    Collections.singletonMap("payload", payload)
            ).withStreamKey(streamKey(topic));
            if (redisTemplate.opsForStream().add(record) == null) {
                throw new IllegalStateException("Missing Redis stream receipt");
            }
            log.debug("[RedisStreamTransport] Sent event {} to stream '{}'", event.getEventId(), topic);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Event serialization failed");
        }
    }

    @Override
    public synchronized void subscribe(String topic, String group, Consumer<AuraEvent> consumer) {
        Objects.requireNonNull(consumer);
        if (stopped) throw new IllegalStateException("Event transport stopped");
        if (listeners.size() >= 16) throw new IllegalStateException("Redis event listener capacity reached");
        listeners.add(new RedisStreamSubscription(redisTemplate, streamKey(topic), group,
                Duration.ofMinutes(1), fields -> {
            try {
                var envelope = objectMapper.readValue(fields.get("payload"), Envelope.class);
                consumer.accept(new ReceivedEvent(envelope));
            } catch (JsonProcessingException invalid) {
                throw new IllegalArgumentException("Invalid event envelope", invalid);
            }
        }));
    }

    @Override
    public TransportType getType() {
        return TransportType.REDIS;
    }

    @Override
    public synchronized void shutdown() {
        stopped = true;
        listeners.forEach(RedisStreamSubscription::close);
        listeners.clear();
    }

    private String streamKey(String topic) {
        return "aura:events:" + topic;
    }
}

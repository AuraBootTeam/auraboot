package com.auraboot.framework.infrastructure.mq.redis;

import com.auraboot.framework.infrastructure.mq.MqMessageHandler;
import com.auraboot.framework.infrastructure.mq.MqProvider;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.data.redis.connection.stream.*;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

/**
 * Redis Streams implementation of {@link MqProvider}.
 * <p>
 * Uses Redis Streams (XADD/XREADGROUP/XACK) for persistent message delivery
 * with consumer groups. Since Redis is already a core dependency, this provider
 * requires no additional infrastructure.
 * <p>
 * Activated when {@code aura.mq.type=redis} is set.
 *
 * <h3>Redis Streams mapping:</h3>
 * <ul>
 *   <li>topic → Redis Stream key (prefixed: {@code aura:mq:{topic}})</li>
 *   <li>groupId → Consumer Group</li>
 *   <li>message → Stream entry with {@code _body} + {@code h:key} fields</li>
 * </ul>
 */
@Slf4j
public class RedisMqProvider implements MqProvider, DisposableBean {

    private static final String STREAM_PREFIX = "aura:mq:";
    private static final String FIELD_BODY = "_body";
    private static final String FIELD_HEADER_PREFIX = "h:";
    private record Subscription(String topic, String group) {}

    private final StringRedisTemplate redis;
    private final Duration idle;
    private final Map<Subscription, RedisStreamSubscription> subscriptions = new HashMap<>();
    private boolean closed;

    public RedisMqProvider(StringRedisTemplate redis) {
        this(redis, Duration.ofMinutes(1));
    }

    RedisMqProvider(StringRedisTemplate redis, Duration idle) {
        this.redis = redis;
        this.idle = idle;
    }

    @Override
    public void send(String topic, String messageBody, Map<String, String> headers) {
        String streamKey = streamKey(topic);

        // Build stream entry: _body + h:key1, h:key2, ...
        Map<String, String> fields = new HashMap<>();
        fields.put(FIELD_BODY, messageBody);
        if (headers != null) {
            headers.forEach((k, v) -> fields.put(FIELD_HEADER_PREFIX + k, v));
        }

        RecordId recordId = redis.opsForStream().add(StreamRecords.string(fields).withStreamKey(streamKey));
        if (recordId == null) throw new IllegalStateException("Missing Redis stream receipt");
        log.debug("Redis MQ sent: stream={}, id={}, bodyLength={}", streamKey, recordId, messageBody.length());
    }

    @Override
    public synchronized void subscribe(String topic, String groupId, MqMessageHandler handler) {
        Objects.requireNonNull(handler);
        if (closed) throw new IllegalStateException("Redis MQ stopped");
        var key = new Subscription(topic, groupId);
        if (subscriptions.containsKey(key)) throw new IllegalStateException("Duplicate Redis MQ subscription");
        subscriptions.put(key, new RedisStreamSubscription(redis, streamKey(topic), groupId, idle, fields -> {
            String body = fields.get(FIELD_BODY);
            if (body == null) throw new IllegalArgumentException("Missing message body");
            Map<String, String> headers = new HashMap<>();
            fields.forEach((k, v) -> {
                if (k.startsWith(FIELD_HEADER_PREFIX)) headers.put(k.substring(FIELD_HEADER_PREFIX.length()), v);
            });
            handler.handle(topic, body, headers);
        }));
    }

    @Override
    public synchronized void unsubscribe(String topic, String groupId) {
        var subscription = subscriptions.remove(new Subscription(topic, groupId));
        if (subscription != null) subscription.close();
    }

    @Override
    public synchronized void destroy() {
        closed = true;
        subscriptions.values().forEach(RedisStreamSubscription::close);
        subscriptions.clear();
    }

    private String streamKey(String topic) {
        return STREAM_PREFIX + topic;
    }
}

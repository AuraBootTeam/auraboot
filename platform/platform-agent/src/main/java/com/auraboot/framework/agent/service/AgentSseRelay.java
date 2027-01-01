package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.event.AgentEvent;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.scheduling.annotation.Async;
import org.springframework.transaction.event.TransactionalEventListener;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Only a tenant refresh hint crosses nodes. Record details require an authorized query. */
@Slf4j
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "aura.agent.sse.relay-namespace")
public class AgentSseRelay {
    private static final Pattern FRAME = Pattern.compile(
            "([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):([1-9][0-9]{0,18})");
    // Slow clients may delay a hint. Bound both worker count and queued messages.
    private final ThreadPoolExecutor delivery = new ThreadPoolExecutor(
            1, 2, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<>(256),
            new org.springframework.scheduling.concurrent.CustomizableThreadFactory("agent-sse-relay-"),
            new ThreadPoolExecutor.DiscardPolicy());

    @jakarta.annotation.PreDestroy
    void close() {
        delivery.shutdownNow();
    }

    private final String origin = UUID.randomUUID().toString();
    private final String channel;
    private final StringRedisTemplate redis;
    private final AgentSseService streams;

    public AgentSseRelay(@Value("${aura.agent.sse.relay-namespace}") String namespace,
                         StringRedisTemplate redis, AgentSseService streams) {
        if (!namespace.matches("[a-zA-Z0-9._-]{1,64}")) {
            throw new IllegalArgumentException("Invalid Agent SSE relay namespace");
        }
        this.channel = "aura:agent:sse:v1:" + namespace;
        this.redis = redis;
        this.streams = streams;
    }

    @Async
    @TransactionalEventListener(fallbackExecution = true)
    public void afterCommit(AgentEvent event) {
        Long tenant = event.getTenantId();
        if (tenant == null || tenant <= 0) return;
        try {
            redis.convertAndSend(channel, origin + ":" + tenant);
        } catch (RuntimeException unavailable) {
            log.warn("Agent refresh relay unavailable ({})", unavailable.getClass().getSimpleName());
        }
    }

    @Bean
    RedisMessageListenerContainer agentSseRedisListenerContainer(RedisConnectionFactory factory) {
        var container = new RedisMessageListenerContainer();
        container.setConnectionFactory(factory);
        container.setTaskExecutor(delivery);
        container.setSubscriptionExecutor(new org.springframework.core.task.SimpleAsyncTaskExecutor("agent-sse-sub-"));
        container.addMessageListener((message, pattern) -> receive(message.getBody()), new ChannelTopic(channel));
        return container;
    }

    void receive(byte[] bytes) {
        if (bytes.length > 56) return;
        var match = FRAME.matcher(new String(bytes, StandardCharsets.US_ASCII));
        if (!match.matches() || origin.equals(match.group(1))) return;
        long tenant;
        try {
            tenant = Long.parseLong(match.group(2));
        } catch (NumberFormatException overflow) {
            return;
        }
        streams.broadcast(tenant, "agent-event", Map.of("type", "refresh"));
    }
}

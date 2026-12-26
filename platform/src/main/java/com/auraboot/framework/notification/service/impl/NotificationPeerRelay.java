package com.auraboot.framework.notification.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.notification.mapper.NotificationMapper;
import com.auraboot.framework.notification.service.impl.NotificationSseServiceImpl.Audience;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;

/** Redis carries invalidations only. Each subscribed node reads its own committed count. */
@Slf4j
@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression("!'${spring.data.redis.host:}'.isEmpty()")
class NotificationPeerRelay {
    static final String CHANNEL = "aura:notification:unread:v1";
    private final String origin = UUID.randomUUID().toString();
    private final StringRedisTemplate redis;
    private final NotificationMapper mapper;
    private final NotificationSseServiceImpl connections;

    NotificationPeerRelay(StringRedisTemplate redis, NotificationMapper mapper, NotificationSseServiceImpl connections) {
        this.redis = redis;
        this.mapper = mapper;
        this.connections = connections;
        connections.attach(this);
    }

    @Bean
    RedisMessageListenerContainer notificationRedisListenerContainer() {
        var container = new RedisMessageListenerContainer();
        container.setConnectionFactory(redis.getRequiredConnectionFactory());
        container.addMessageListener((message, pattern) ->
                receive(new String(message.getBody(), StandardCharsets.UTF_8)), new ChannelTopic(CHANNEL));
        return container;
    }

    void publish(Audience audience) {
        try {
            redis.convertAndSend(CHANNEL, origin + ":" + audience.tenant() + ":" + audience.user());
        } catch (RuntimeException ex) {
            log.warn("Notification peer signal unavailable ({})", ex.getClass().getSimpleName());
        }
    }

    void receive(String signal) {
        if (signal.length() > 80) return;
        String[] fields = signal.split(":", -1);
        if (fields.length != 3 || origin.equals(fields[0])) return;
        try {
            var audience = new Audience(Long.parseLong(fields[1]), Long.parseLong(fields[2]));
            if (!connections.subscribed(audience)) return;
            var snapshot = new MetaContext.Snapshot(audience.tenant(), audience.user(), null, null,
                    Set.of(), null, null, null, null);
            MetaContext.runWithSnapshot(snapshot, () -> connections.sendLocal(audience,
                    mapper.countUnread(audience.tenant(), audience.user())));
        } catch (NumberFormatException ignored) {
            // Ignore malformed signals.
        } catch (RuntimeException ex) {
            log.warn("Notification peer refresh unavailable ({})", ex.getClass().getSimpleName());
        }
    }
}

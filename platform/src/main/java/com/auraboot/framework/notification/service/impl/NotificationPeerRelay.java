package com.auraboot.framework.notification.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.notification.mapper.NotificationMapper;
import com.auraboot.framework.notification.service.impl.NotificationSseServiceImpl.Audience;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.Iterator;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.data.redis.connection.SubscriptionListener;
import org.springframework.scheduling.annotation.Scheduled;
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
class NotificationPeerRelay implements MessageListener, SubscriptionListener {
    private final AtomicBoolean refreshRequested = new AtomicBoolean();
    private Iterator<Audience> pending = java.util.Collections.emptyIterator();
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
        container.addMessageListener(this, new ChannelTopic(CHANNEL));
        return container;
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        receive(new String(message.getBody(), StandardCharsets.UTF_8));
    }

    @Override
    public void onChannelSubscribed(byte[] channel, long count) {
        // Redis pub/sub cannot replay a gap. Keep database work off its I/O thread.
        refreshRequested.set(true);
    }

    // The publisher may have lost Redis while the subscriber stayed connected.
    @Scheduled(fixedDelay = 60000, initialDelay = 60000)
    public void requestRefresh() { refreshRequested.set(true); }

    @Scheduled(fixedDelay = 1000)
    public void reconcile() {
        if (!pending.hasNext() && refreshRequested.getAndSet(false)) pending = connections.audiences();
        for (int i = 0; i < 32 && pending.hasNext(); i++) refresh(pending.next());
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
            refresh(new Audience(Long.parseLong(fields[1]), Long.parseLong(fields[2])));
        } catch (NumberFormatException ignored) {
            // Ignore malformed signals.
        }
    }

    private void refresh(Audience audience) {
        if (audience.tenant() == null || !connections.subscribed(audience)) return;
        try {
            var snapshot = new MetaContext.Snapshot(audience.tenant(), audience.user(), null, null,
                    Set.of(), null, null, null, null);
            MetaContext.runWithSnapshot(snapshot, () -> connections.sendLocal(audience,
                    mapper.countUnread(audience.tenant(), audience.user())));
        } catch (RuntimeException ex) {
            log.warn("Notification peer refresh unavailable ({})", ex.getClass().getSimpleName());
        }
    }
}

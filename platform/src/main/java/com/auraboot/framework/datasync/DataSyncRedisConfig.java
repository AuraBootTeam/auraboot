package com.auraboot.framework.datasync;

import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;

/**
 * Redis Pub/Sub configuration for data sync cross-instance broadcasting.
 * Only activated when {@code spring.data.redis.host} is explicitly set.
 */
@Configuration
@ConditionalOnExpression("!'${spring.data.redis.host:}'.isEmpty()")
public class DataSyncRedisConfig {

    @Bean
    public RedisMessageListenerContainer dataSyncRedisListenerContainer(
            RedisConnectionFactory connectionFactory,
            DataSyncRedisSubscriber subscriber, DataSyncBindingRelay relay) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(connectionFactory);
        container.addMessageListener(subscriber, new ChannelTopic(DataSyncEventListener.CHANNEL));
        container.addMessageListener(relay, new ChannelTopic(DataSyncBindingRelay.CHANNEL));
        return container;
    }
}

package com.auraboot.framework.im.pubsub;

import com.auraboot.framework.im.dto.WsFrame;
import com.auraboot.framework.im.websocket.ImSessionRegistry;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

/** Only for an isolated, disposable three-primary cluster. Uses the actual IM channel. */
@EnabledIfEnvironmentVariable(named = "AURA_IM_DISPOSABLE_REDIS_PORTS", matches = "[0-9]+,[0-9]+,[0-9]+")
class RedisReceiptClusterIT {
    private final ObjectMapper json = new ObjectMapper();

    private class Node implements AutoCloseable {
        final LettuceConnectionFactory connection;
        final RedisBroadcaster broadcaster;
        final ImSessionRegistry sessions = new ImSessionRegistry();
        final RedisMessageListenerContainer listener;
        final Semaphore processed = new Semaphore(0);
        final LinkedBlockingQueue<String> delivered = new LinkedBlockingQueue<>();

        Node(String port) throws Exception {
            connection = new LettuceConnectionFactory("127.0.0.1", Integer.parseInt(port));
            connection.afterPropertiesSet();
            broadcaster = new RedisBroadcaster(new StringRedisTemplate(connection), sessions, json);
            listener = new ImRedisConfig().imRedisListenerContainer(connection, broadcaster,
                    new ImPresenceProbe(sessions, new StringRedisTemplate(connection), json));
            // Wait for the entire callback, including any erroneous additional sends.
            listener.setTaskExecutor(task -> {
                task.run();
                processed.release();
            });
            listener.setSubscriptionExecutor(new org.springframework.core.task.SimpleAsyncTaskExecutor());
            listener.afterPropertiesSet();
            listener.start();
        }

        void device(long user, long tenant) throws Exception {
            WebSocketSession socket = mock(WebSocketSession.class);
            when(socket.isOpen()).thenReturn(true);
            when(socket.getAttributes()).thenReturn(Map.of("tenantId", tenant));
            doAnswer(call -> {
                TextMessage frame = call.getArgument(0);
                delivered.add(user + "/" + tenant + "/" + json.readTree(frame.getPayload()).path("data").asText());
                return null;
            }).when(socket).sendMessage(any(TextMessage.class));
            sessions.register(user, socket);
        }

        @Override
        public void close() throws Exception {
            try {
                listener.destroy();
            } finally {
                connection.destroy();
            }
        }
    }

    @Test
    void separatesTenantAndUserOnEverySubscriber() throws Exception {
        String[] ports = System.getenv("AURA_IM_DISPOSABLE_REDIS_PORTS").split(",");
        assertThat(ports).doesNotHaveDuplicates();
        try (var a = new Node(ports[0]); var b = new Node(ports[1]); var c = new Node(ports[2])) {
            var nodes = List.of(a, b, c);
            for (Node node : nodes) {
                node.device(91, 11);
                node.device(91, 12);
                node.device(92, 11);
            }
            for (Node publisher : nodes) {
                publisher.broadcaster.publishToTenantUser(11, 91, frame("已暂停"));
                publisher.broadcaster.publishToTenantUser(12, 91, frame("已完成"));
                publisher.broadcaster.publishToTenantUser(11, 92, frame("确认"));
                for (Node node : nodes) {
                    assertThat(node.processed.tryAcquire(3, 5, TimeUnit.SECONDS)).isTrue();
                    assertThat(node.delivered).containsExactly("91/11/已暂停", "91/12/已完成", "92/11/确认");
                    node.delivered.clear();
                }
            }
        }
    }

    private WsFrame frame(String state) {
        return WsFrame.builder().type("MESSAGE").data(state).build();
    }
}

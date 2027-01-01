package com.auraboot.framework.im.pubsub;

import com.auraboot.framework.im.dto.WsFrame;
import com.auraboot.framework.im.websocket.ImSessionRegistry;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Two independent subscriptions, an isolated Redis process and recording WebSocket transports. */
@EnabledIfEnvironmentVariable(named = "AURA_IM_REDIS_TEST", matches = "true")
class ImRedisDeliveryTest {
    @Test
    void redisAndDirectWritesShareOneConnectionLock(@TempDir Path directory) throws Exception {
        int port;
        try (var socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            port = socket.getLocalPort();
        }
        var log = directory.resolve("redis.log");
        var server = new ProcessBuilder("redis-server", "--bind", "127.0.0.1", "--port", Integer.toString(port),
                "--save", "", "--appendonly", "no", "--dir", directory.toString())
                .redirectErrorStream(true).redirectOutput(log.toFile()).start();
        try {
            long start = System.nanoTime();
            while (server.isAlive() && !Files.readString(log).contains("Ready to accept connections")) {
                if (System.nanoTime() - start > TimeUnit.SECONDS.toNanos(8)) throw new AssertionError("Redis startup");
                Thread.sleep(20);
            }
            assertThat(server.isAlive()).isTrue();
            var factory = new LettuceConnectionFactory("127.0.0.1", port);
            try {
                factory.afterPropertiesSet();
                exercise(factory);
            } finally {
                factory.destroy();
            }
        } finally {
            server.destroy();
            if (!server.waitFor(5, TimeUnit.SECONDS)) server.destroyForcibly().waitFor();
        }
    }

    private void exercise(LettuceConnectionFactory factory) throws Exception {
        var mapper = new ObjectMapper();
        var template = new StringRedisTemplate(factory);
        var registry = new ImSessionRegistry();
        var remote = new ImSessionRegistry();
        var first = new RedisBroadcaster(template, registry, mapper);
        var second = new RedisBroadcaster(template, remote, mapper);
        var config = new ImRedisConfig();
        var a = config.imRedisListenerContainer(factory, first, new ImPresenceProbe(registry, template, mapper));
        var b = config.imRedisListenerContainer(factory, second, new ImPresenceProbe(remote, template, mapper));
        var held = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var arrived = new CountDownLatch(2);
        var active = new AtomicInteger();
        var maximum = new AtomicInteger();
        var deliveries = new CopyOnWriteArrayList<String>();
        var local = mock(WebSocketSession.class);
        var peer = mock(WebSocketSession.class);
        var otherTenant = mock(WebSocketSession.class);
        for (var socket : List.of(local, peer, otherTenant)) {
            when(socket.isOpen()).thenReturn(true);
            when(socket.getAttributes()).thenReturn(Map.of("tenantId", socket == otherTenant ? 2L : 1L));
        }
        registry.register(7L, local);
        registry.register(7L, local);
        remote.register(7L, peer);
        remote.register(7L, otherTenant);
        doAnswer(call -> {
            maximum.accumulateAndGet(active.incrementAndGet(), Math::max);
            try {
                String text = call.getArgument(0, TextMessage.class).getPayload();
                if ("direct".equals(text)) {
                    held.countDown();
                    if (!release.await(8, TimeUnit.SECONDS)) throw new AssertionError("release timeout");
                } else {
                    deliveries.add(mapper.readTree(text).path("type").asText());
                }
            } finally {
                active.decrementAndGet();
            }
            return null;
        }).when(local).sendMessage(any());
        doAnswer(call -> { arrived.countDown(); return null; }).when(peer).sendMessage(any());
        try (var jobs = Executors.newFixedThreadPool(8)) {
            a.setTaskExecutor(jobs);
            b.setTaskExecutor(jobs);
            a.afterPropertiesSet();
            b.afterPropertiesSet();
            try {
                a.start();
                b.start();
                var reply = jobs.submit(() -> {
                    ImSessionRegistry.sendIfOpen(local, new TextMessage("direct"), null);
                    return null;
                });
                assertThat(held.await(3, TimeUnit.SECONDS)).isTrue();
                first.publishToTenantUser(1, 7, WsFrame.builder().type("first").build());
                second.publishToTenantUser(1, 7, WsFrame.builder().type("second").build());
                assertThat(arrived.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(deliveries).isEmpty();
                release.countDown();
                reply.get(3, TimeUnit.SECONDS);
                verify(local, timeout(5000).times(3)).sendMessage(any());
            } finally {
                release.countDown();
                a.destroy();
                b.destroy();
            }
        }
        assertThat(maximum.get()).isOne();
        assertThat(deliveries).containsExactlyInAnyOrder("first", "second");
        verify(peer, times(2)).sendMessage(any());
        verify(otherTenant, never()).sendMessage(any());
    }
}

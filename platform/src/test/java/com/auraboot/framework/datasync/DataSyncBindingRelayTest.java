package com.auraboot.framework.datasync;

import com.auraboot.framework.application.tenant.MetaContext;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.assertThat;

class DataSyncBindingRelayTest {
    @EnabledIfEnvironmentVariable(named = "AURA_SSE_REDIS_TEST", matches = "true")
    @Test
    void crossNodeBindingArrivesBeforeSuccess(@TempDir Path directory) throws Exception {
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
        var mapper = new ObjectMapper().setSerializationInclusion(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY);
        var template = new StringRedisTemplate(factory);
        var owner = new DataSyncSseRegistry();
        var router = new DataSyncSseRegistry();
        var first = new DataSyncBindingRelay(owner,template,mapper);
        var second = new DataSyncBindingRelay(router,template,mapper);
        var config = new DataSyncRedisConfig();
        var a = config.dataSyncRedisListenerContainer(factory,new DataSyncRedisSubscriber(owner,mapper),first);
        var b = config.dataSyncRedisListenerContainer(factory,new DataSyncRedisSubscriber(router,mapper),second);
        var count = new AtomicInteger();
        var connection = owner.registerEmitter(7L,42L,new DataSyncSseRegistryTest.TestSseEmitter(count));
        var controller = new DataSyncController(router, Optional.of(second));
        var request = new DataSyncController.SubscribeRequest();
        request.setConnectionId(connection);
        request.setModelCodes(Set.of("orders"));
        try {
            a.afterPropertiesSet();
            b.afterPropertiesSet();
            a.start();
            b.start();
            MetaContext.setContext(42L,7L,"user","name");
            assertThat(controller.subscribe(request).get(4,TimeUnit.SECONDS).getStatusCode().value()).isEqualTo(200);
            template.convertAndSend(DataSyncEventListener.CHANNEL,mapper.writeValueAsString(
                    new DataSyncMessage(42L,"orders","UPDATE","row",8L)));
            org.awaitility.Awaitility.await().atMost(4,TimeUnit.SECONDS).until(() -> count.get()==1);
            MetaContext.setContext(43L,7L,"user","name");
            request.setModelCodes(Set.of("other"));
            assertThat(controller.subscribe(request).get(4,TimeUnit.SECONDS).getStatusCode().value()).isEqualTo(503);
            owner.pushToSubscribers(new DataSyncMessage(42L,"orders","UPDATE","row",8L));
            assertThat(count.get()).isEqualTo(2);
            MetaContext.setContext(42L,7L,"user","name");
            request.setModelCodes(Set.of());
            assertThat(controller.subscribe(request).get(4,TimeUnit.SECONDS).getStatusCode().value()).isEqualTo(200);
            owner.pushToSubscribers(new DataSyncMessage(42L,"orders","UPDATE","row",8L));
            assertThat(count.get()).isEqualTo(2);
        } finally {
            MetaContext.clear();
            a.destroy();
            b.destroy();
        }
    }

    @Test void onlyConnectionOwnerCanReplaceLocalBinding() {
        var registry = new DataSyncSseRegistry();
        var id = registry.registerEmitter(7L,42L,new SseEmitter());
        assertThat(id).isBetween(1L,(1L<<53)-1);
        assertThat(registry.bind(id,42L,8L,Set.of("other"))).isFalse();
        assertThat(registry.bind(id,43L,7L,Set.of("other"))).isFalse();
        assertThat(registry.bind(id,42L,7L,Set.of("orders"))).isTrue();
        registry.removeConnection(id);
        assertThat(registry.bind(id,42L,7L,Set.of("orders"))).isFalse();
    }
}

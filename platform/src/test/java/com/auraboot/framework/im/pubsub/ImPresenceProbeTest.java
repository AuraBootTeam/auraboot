package com.auraboot.framework.im.pubsub;

import com.auraboot.framework.im.websocket.ImSessionRegistry;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.DefaultMessage;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.stream.LongStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class ImPresenceProbeTest {
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final ObjectMapper mapper = new ObjectMapper();
    private final ImPresenceProbe probe = new ImPresenceProbe(new ImSessionRegistry(), redis, mapper);

    @Test
    void onlyRepliesForThisNodeTenantAndCandidatesCanSuppress() throws Exception {
        probe.online(42L,List.of()); // no request
        verifyNoInteractions(redis);
        when(redis.convertAndSend(eq(ImPresenceProbe.REQUEST), anyString())).thenAnswer(call -> {
            var frame = (com.fasterxml.jackson.databind.node.ObjectNode)mapper.readTree((String)call.getArgument(1));
            byte[] channel = probe.replyChannel().getBytes(StandardCharsets.UTF_8);
            frame.putArray("users").add(7);
            frame.put("tenant",43);
            probe.onMessage(new DefaultMessage(channel,mapper.writeValueAsBytes(frame)),null);
            frame.put("tenant",42);
            frame.putArray("users").add(7).add(9);
            probe.onMessage(new DefaultMessage(channel,mapper.writeValueAsBytes(frame)),null);
            frame.putArray("users").add(8);
            probe.onMessage(new DefaultMessage(channel,mapper.writeValueAsBytes(frame)),null);
            return 2L;
        });
        assertThat(probe.online(42L,List.of(7L,8L))).containsExactly(8L);
    }

    @Test
    void blockedPublishCannotPinCallerUntilRedisTimeout() throws Exception {
        var started = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        when(redis.convertAndSend(anyString(),anyString())).thenAnswer(call -> {
            started.countDown();
            release.await(5, java.util.concurrent.TimeUnit.SECONDS);
            return 1L;
        });
        try {
            var answer = java.util.concurrent.CompletableFuture.supplyAsync(() -> probe.online(42L,List.of(7L)));
            assertThat(started.await(2,java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            assertThat(answer.get(1,java.util.concurrent.TimeUnit.SECONDS)).isEmpty();
        } finally {
            release.countDown();
        }
    }

    @Test
    void timeoutAndPublishFailureKeepRecipientsEligibleAndFreeCapacity() {
        when(redis.convertAndSend(anyString(),anyString())).thenThrow(new IllegalStateException());
        for (int i=0;i<65;i++) assertThat(probe.online(42L,List.of(7L))).isEmpty();
        verify(redis,times(65)).convertAndSend(anyString(),anyString());
        reset(redis);
        assertThat(probe.online(42L, LongStream.rangeClosed(1,257).boxed().toList())).isEmpty();
        verify(redis,times(2)).convertAndSend(eq(ImPresenceProbe.REQUEST),anyString());
    }
}

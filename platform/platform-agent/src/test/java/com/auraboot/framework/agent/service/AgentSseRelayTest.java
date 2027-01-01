package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.event.AgentEvent;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.nio.charset.StandardCharsets;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class AgentSseRelayTest {
    private final StringRedisTemplate redis = mock(StringRedisTemplate.class);
    private final AgentSseService streams = mock(AgentSseService.class);
    private final AgentSseRelay relay = new AgentSseRelay("trial", redis, streams);
    private final AgentEvent event = new AgentEvent(42L, "progress", "agent", "task", "pid",
            Map.of("title", "not-on-wire"));

    @Test
    void onlyOriginAndTenantCrossRedisAndOriginSkipsEcho() {
        relay.afterCommit(event);
        var frame = ArgumentCaptor.forClass(String.class);
        verify(redis).convertAndSend(eq("aura:agent:sse:v1:trial"), frame.capture());
        assertTrue(frame.getValue().matches("[a-f0-9-]{36}:42"));
        byte[] bytes = frame.getValue().getBytes(StandardCharsets.US_ASCII);
        relay.receive(bytes);
        verifyNoInteractions(streams);
        new AgentSseRelay("trial", redis, streams).receive(bytes);
        verify(streams).broadcast(42L, "agent-event", Map.of("type", "refresh"));
    }

    @Test
    void rejectsInvalidTenantsAndFrames() {
        String prefix = "00000000-0000-0000-0000-000000000000:";
        for (String value : new String[]{"", "0", "-1", "42:43", "9223372036854775808", "1".repeat(64)}) {
            relay.receive((prefix + value).getBytes(StandardCharsets.US_ASCII));
        }
        relay.receive("foo:42".getBytes(StandardCharsets.US_ASCII));
        verifyNoInteractions(streams);
        assertThrows(IllegalArgumentException.class, () -> new AgentSseRelay("", redis, streams));
    }

    @Test
    void unavailableRedisDoesNotFailPublisherOrDuplicateLocalDelivery() {
        when(redis.convertAndSend(anyString(), anyString())).thenThrow(new IllegalStateException());
        assertDoesNotThrow(() -> relay.afterCommit(event));
        verify(redis).convertAndSend(anyString(), anyString());
        verifyNoInteractions(streams);
    }
}

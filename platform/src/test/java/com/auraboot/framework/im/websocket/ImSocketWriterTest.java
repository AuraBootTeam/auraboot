package com.auraboot.framework.im.websocket;

import jakarta.websocket.RemoteEndpoint;
import jakarta.websocket.SendHandler;
import jakarta.websocket.SendResult;
import jakarta.websocket.Session;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.adapter.NativeWebSocketSession;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class ImSocketWriterTest {
    private final NativeWebSocketSession socket = mock(NativeWebSocketSession.class);
    private final RemoteEndpoint.Async remote = mock(RemoteEndpoint.Async.class);
    private final ArrayDeque<SendHandler> completions = new ArrayDeque<>();
    private final List<String> sent = new ArrayList<>();
    private final ImSessionRegistry registry = new ImSessionRegistry();

    @BeforeEach
    void setup() {
        Session transport = mock(Session.class);
        when(socket.getNativeSession(Session.class)).thenReturn(transport);
        when(transport.getAsyncRemote()).thenReturn(remote);
        when(socket.isOpen()).thenReturn(true);
        var attrs = new HashMap<String,Object>();
        attrs.put("tenantId",42L);
        when(socket.getAttributes()).thenReturn(attrs);
        doAnswer(call -> {
            sent.add(call.getArgument(0));
            completions.add(call.getArgument(1));
            return null;
        }).when(remote).sendText(anyString(),any(SendHandler.class));
        ImSocketWriter.install(socket);
        registry.register(7L,socket);
        verify(remote).setSendTimeout(5000);
    }

    private void send(String text, Long tenant) throws IOException {
        ImSessionRegistry.sendIfOpen(socket,new TextMessage(text),tenant);
    }

    @Test
    void serializedFifoAcrossDirectAndScopedWrites() throws Exception {
        send("first", null);
        send("other", 43L);
        send("second", 42L);
        assertThat(sent).containsExactly("first");
        completions.remove().onResult(new SendResult());
        assertThat(sent).containsExactly("first","second");
        completions.remove().onResult(new SendResult());
        send("last",null);
        assertThat(sent).containsExactly("first","second","last");
    }

    @Test
    void stalledSocketStopsAtFrameLimitAndLateCallbackCannotRestartIt() throws Exception {
        for (int i=0;i<64;i++) send("test",42L);
        assertThat(registry.isOnline(42L,7L)).isTrue();
        send("overflow",null);
        assertThat(registry.isOnline(42L,7L)).isFalse();
        completions.remove().onResult(new SendResult());
        send("closed",null);
        verify(socket).close(CloseStatus.SESSION_NOT_RELIABLE);
        assertThat(sent).containsExactly("test");
    }

    @Test
    void byteLimitCountsUtf8AndInFlightPayload() throws Exception {
        send("a".repeat(1024*1024-2),null);
        send("中",42L);
        verify(socket).close(CloseStatus.SESSION_NOT_RELIABLE);
        assertThat(sent).hasSize(1);
    }

    @Test
    void failedCompletionDropsRemainingFrames() throws Exception {
        send("one",null);
        send("two",42L);
        completions.remove().onResult(new SendResult(new IOException()));
        verify(socket).close(CloseStatus.SESSION_NOT_RELIABLE);
        assertThat(sent).containsExactly("one");
    }
}

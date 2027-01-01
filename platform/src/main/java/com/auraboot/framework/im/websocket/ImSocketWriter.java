package com.auraboot.framework.im.websocket;

import jakarta.websocket.RemoteEndpoint;
import jakarta.websocket.SendResult;
import jakarta.websocket.Session;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.adapter.NativeWebSocketSession;

import java.io.IOException;
import java.util.ArrayDeque;

/** One in-flight send per Jakarta socket. The head counts against both limits until completion. */
@Slf4j
final class ImSocketWriter {
    private static final String KEY = ImSocketWriter.class.getName();
    private static final int MAX_FRAMES = 64;
    private static final int MAX_BYTES = 1024 * 1024;
    private final WebSocketSession socket;
    private final RemoteEndpoint.Async remote;
    private final ArrayDeque<TextMessage> queue = new ArrayDeque<>();
    private int bytes;
    private boolean closed;

    private ImSocketWriter(WebSocketSession socket, RemoteEndpoint.Async remote) {
        this.socket = socket;
        this.remote = remote;
        remote.setSendTimeout(5000);
    }

    static void install(WebSocketSession socket) {
        if (socket instanceof NativeWebSocketSession nativeSocket) {
            Session session = nativeSocket.getNativeSession(Session.class);
            if (session != null) {
                socket.getAttributes().put(KEY, new ImSocketWriter(socket, session.getAsyncRemote()));
            }
        }
    }

    static ImSocketWriter get(WebSocketSession socket) {
        return (ImSocketWriter) socket.getAttributes().get(KEY);
    }

    synchronized boolean accepting() {
        return !closed;
    }

    synchronized void stop() {
        closed = true;
        queue.clear();
        bytes = 0;
    }

    void offer(TextMessage frame) {
        boolean overflow;
        synchronized (this) {
            if (closed) return;
            overflow = queue.size() >= MAX_FRAMES || frame.getPayloadLength() > MAX_BYTES - bytes;
            if (overflow) {
                stop();
            } else {
                queue.addLast(frame);
                bytes += frame.getPayloadLength();
                if (queue.size() != 1) return;
            }
        }
        if (overflow) closeUnreliable();
        else sendHead();
    }

    private void sendHead() {
        TextMessage head;
        synchronized (this) {
            if (closed) return;
            head = queue.getFirst();
        }
        try {
            remote.sendText(head.getPayload(), this::completed);
        } catch (RuntimeException failed) {
            stop();
            closeUnreliable();
        }
    }

    private void completed(SendResult result) {
        synchronized (this) {
            if (closed) return;
            if (result.isOK()) {
                bytes -= queue.removeFirst().getPayloadLength();
                if (queue.isEmpty()) return;
            } else {
                stop();
            }
        }
        if (result.isOK()) sendHead();
        else closeUnreliable();
    }

    private void closeUnreliable() {
        try {
            if (socket.isOpen()) socket.close(CloseStatus.SESSION_NOT_RELIABLE);
        } catch (IOException | IllegalStateException failure) {
            log.debug("IM socket already closing: {}", socket.getId());
        }
    }
}

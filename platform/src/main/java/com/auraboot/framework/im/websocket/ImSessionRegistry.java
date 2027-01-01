package com.auraboot.framework.im.websocket;

import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Tracks online users and their WebSocket sessions.
 * A user can have multiple sessions (multiple devices/tabs).
 */
@Component
public class ImSessionRegistry {

    // userId -> list of active sessions
    private final ConcurrentHashMap<Long, List<WebSocketSession>> sessions = new ConcurrentHashMap<>();

    public void register(Long userId, WebSocketSession session) {
        sessions.compute(userId, (id, current) -> {
            if (current == null) return List.of(session);
            if (current.contains(session)) return current;
            var next = new ArrayList<>(current);
            next.add(session);
            return List.copyOf(next);
        });
    }

    public void unregister(Long userId, WebSocketSession session) {
        sessions.computeIfPresent(userId, (id, current) -> {
            var next = new ArrayList<>(current);
            next.remove(session);
            return next.isEmpty() ? null : List.copyOf(next);
        });
    }

    public List<WebSocketSession> getSessions(Long userId) {
        return sessions.getOrDefault(userId, List.of());
    }

    public boolean isOnline(Long userId) {
        return sessions.containsKey(userId);
    }

    public boolean isOnline(Long tenantId, Long userId) {
        return tenantId != null && getSessions(userId).stream().anyMatch(session -> {
            if (!session.isOpen() || !tenantId.equals(session.getAttributes().get("tenantId"))) return false;
            var writer = ImSocketWriter.get(session);
            return writer == null || writer.accepting();
        });
    }

    public Collection<Long> getOnlineUserIds() {
        return Set.copyOf(sessions.keySet());
    }

    /** Direct replies and broadcasts share a writer. Non-Jakarta transports use a per-session lock. */
    public static void sendIfOpen(WebSocketSession session, TextMessage message, Long tenantId) throws IOException {
        var writer = ImSocketWriter.get(session);
        if (writer != null) {
            if (session.isOpen() && (tenantId == null || tenantId.equals(session.getAttributes().get("tenantId")))) {
                writer.offer(message);
            }
            return;
        }
        synchronized (session) {
            if (session.isOpen() && (tenantId == null || tenantId.equals(session.getAttributes().get("tenantId")))) {
                session.sendMessage(message);
            }
        }
    }
}

package com.auraboot.framework.notification.service.impl;

import com.auraboot.framework.runtime.LocalRuntime;
import com.auraboot.framework.runtime.RuntimeLifecycle;
import static com.auraboot.framework.runtime.RuntimeAdmission.Capability.NOTIFICATION_STREAM;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.notification.service.NotificationSseService;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Implementation of NotificationSseService.
 * Manages SSE connections for real-time notification updates.
 *
 * @since 5.2.0
 */
@Slf4j
@Service
public class NotificationSseServiceImpl implements NotificationSseService {
    @org.springframework.beans.factory.annotation.Autowired
    private RuntimeLifecycle runtime = new LocalRuntime();

    record Audience(Long tenant, Long user) {}
    private static final class Connection extends SseEmitter {
        final Audience audience;
        final RuntimeLifecycle.Reservation permit;
        private Integer lastCount;
        private volatile boolean evicted;

        synchronized void sendCount(int count, boolean initial) throws IOException {
            if (lastCount != null && (initial || lastCount == count)) return;
            send(SseEmitter.event().name("unread-count").data(Map.of("count", count)));
            lastCount = count;
        }
        Connection(Audience audience, RuntimeLifecycle.Reservation permit) {
            super(SSE_TIMEOUT);
            this.audience = audience;
            this.permit = permit;
        }
    }

    private volatile NotificationPeerRelay relay;
    void attach(NotificationPeerRelay relay) { this.relay = relay; }

    /**
     * Map of tenant and user ID to list of active SSE emitters.
     * Supports multiple connections per user (e.g., multiple browser tabs).
     */
    private final Map<Audience, CopyOnWriteArrayList<Connection>> userEmitters = new ConcurrentHashMap<>();

    /**
     * SSE connection timeout: 5 minutes. Aligned with BFF connectionTimeout.
     * Clients auto-reconnect via EventSource. Short timeout prevents zombie connections
     * when BFF/client disconnects without clean close.
     */
    private static final long SSE_TIMEOUT = 5 * 60 * 1000L;

    /**
     * Maximum SSE connections per user. When exceeded, the oldest connection is completed
     * to make room for the new one. Prevents resource exhaustion from stale tabs.
     */
    private static final int MAX_CONNECTIONS_PER_USER = 3;

    @Override
    public SseEmitter subscribe(Long userId) {
        // Defensive check: ensure caller can only subscribe to their own notifications
        try {
            Long currentUserId = MetaContext.getCurrentUserId();
            if (currentUserId != null && !currentUserId.equals(userId)) {
                throw new SecurityException("Cannot subscribe to another user's notifications");
            }
        } catch (SecurityException e) {
            throw e;
        } catch (Exception ignored) {
            // No MetaContext available (e.g., internal calls) — allow
        }

        var audience = new Audience(MetaContext.getCurrentTenantId(), userId);
        var permit = runtime.begin(NOTIFICATION_STREAM)
                .orElseThrow(() -> new IllegalStateException("Notification stream admission closed"));
        var emitter = new Connection(audience, permit);
        var evicted = new java.util.ArrayList<Connection>();
        userEmitters.compute(audience, (key, current) -> {
            var list = current == null ? new CopyOnWriteArrayList<Connection>() : current;
            while (list.size() >= MAX_CONNECTIONS_PER_USER) evicted.add(list.remove(0));
            list.add(emitter);
            return list;
        });
        evicted.forEach(old -> {
            old.evicted = true;
            old.permit.close();
            old.complete();
        });
        log.debug("SSE connection established for user {}, total connections: {}",
                userId, getActiveConnectionCount(userId));

        // NOTE: lifecycle callbacks (onCompletion/onTimeout/onError) are NOT registered here.
        // The controller sets unified callbacks that clean up both NotificationSseService
        // and DataSyncSseRegistry, avoiding the dual-callback overwrite problem.

        // Send initial connection confirmation
        try {
            emitter.send(SseEmitter.event()
                    .name("connected")
                    .data(Map.of("status", "connected")));
        } catch (IOException | IllegalStateException e) {
            log.warn("Failed to send initial SSE event to user {}: {}", userId, e.getMessage());
            removeEmitter(userId, emitter);
        }

        return emitter;
    }

    @Override
    public void pushUnreadCount(Long userId, int count) {
        var audience = new Audience(MetaContext.getCurrentTenantId(), userId);
        afterCommit(() -> {
            publish(audience);
            sendLocal(audience, count);
        });
    }

    @Override
    public void notifyPeers(Long tenantId, Long userId) {
        if (relay != null) afterCommit(() -> publish(new Audience(tenantId, userId)));
    }

    private void publish(Audience audience) {
        if (relay != null && audience.tenant() != null) relay.publish(audience);
    }

    private static void afterCommit(Runnable action) {
        if (TransactionSynchronizationManager.isSynchronizationActive()
                && TransactionSynchronizationManager.isActualTransactionActive()
                && !TransactionSynchronizationManager.isCurrentTransactionReadOnly()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override public void afterCommit() { action.run(); }
            });
        } else {
            action.run();
        }
    }

    @Override
    public boolean wasEvicted(SseEmitter emitter) {
        return emitter instanceof Connection connection && connection.evicted;
    }

    @Override
    public void sendInitialCount(SseEmitter emitter, int count) throws IOException {
        if (emitter instanceof Connection connection) connection.sendCount(count, true);
        else NotificationSseService.super.sendInitialCount(emitter, count);
    }

    java.util.Iterator<Audience> audiences() { return userEmitters.keySet().iterator(); }

    boolean subscribed(Audience audience) { return userEmitters.containsKey(audience); }

    void sendLocal(Audience audience, int count) {
        Long userId = audience.user();
        CopyOnWriteArrayList<Connection> emitters = userEmitters.get(audience);
        if (emitters == null || emitters.isEmpty()) {
            log.debug("No active SSE connections for user {}, skipping push", userId);
            return;
        }

        for (Connection emitter : emitters) {
            try {
                emitter.sendCount(count, false);
                log.debug("Pushed unread count {} to user {}", count, userId);
            } catch (IOException | IllegalStateException e) {
                log.debug("Failed to push to user {}, removing connection: {}", userId, e.getMessage());
                removeEmitter(userId, emitter);
            }
        }
    }

    @Override
    public int getActiveConnectionCount(Long userId) {
        CopyOnWriteArrayList<Connection> emitters = userEmitters.get(new Audience(MetaContext.getCurrentTenantId(), userId));
        return emitters != null ? emitters.size() : 0;
    }

    @Override
    public int getTotalActiveConnections() {
        return userEmitters.values().stream()
                .mapToInt(CopyOnWriteArrayList::size)
                .sum();
    }

    /**
     * Send heartbeat to all connections every 30 seconds to prevent
     * proxies/load balancers from closing idle connections.
     */
    @Scheduled(fixedRate = 30000)
    public void sendHeartbeat() {
        if (userEmitters.isEmpty()) {
            return;
        }

        log.debug("Sending heartbeat to {} users", userEmitters.size());
        for (Map.Entry<Audience, CopyOnWriteArrayList<Connection>> entry : userEmitters.entrySet()) {
            Long userId = entry.getKey().user();
            for (SseEmitter emitter : entry.getValue()) {
                try {
                    emitter.send(SseEmitter.event()
                            .name("heartbeat")
                            .data(Map.of("timestamp", System.currentTimeMillis())));
                } catch (IOException | IllegalStateException e) {
                    log.debug("Heartbeat failed for user {}, removing connection", userId);
                    removeEmitter(userId, emitter);
                }
            }
        }
    }

    /**
     * Remove an emitter from the user's connection list.
     * Called by the controller's unified lifecycle callbacks.
     */
    public void removeEmitter(Long userId, SseEmitter emitter) {
        if (!(emitter instanceof Connection connection) || !connection.audience.user().equals(userId)) return;
        userEmitters.computeIfPresent(connection.audience, (key, list) -> {
            if (list.remove(emitter)) connection.permit.close();
            return list.isEmpty() ? null : list;
        });
    }
}

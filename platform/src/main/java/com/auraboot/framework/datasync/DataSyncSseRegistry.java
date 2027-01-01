package com.auraboot.framework.datasync;

import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;

/**
 * Per-emitter subscription registry for real-time data sync.
 * Each SSE connection gets a unique connectionId with its own set of subscribed modelCodes.
 * Thread-safe via ConcurrentHashMap.
 */
@Slf4j
@Component
public class DataSyncSseRegistry {

    // Numeric wire contract: use the safe integer range supported by browser clients.
    private static final long ID_LIMIT = 1L << 53;

    record ConnectionInfo(
        Long connectionId,
        Long userId,
        Long tenantId,
        SseEmitter emitter,
        Set<String> modelCodes
    ) {}

    // connectionId → ConnectionInfo
    private final ConcurrentHashMap<Long, ConnectionInfo> connections = new ConcurrentHashMap<>();

    // modelCode → Set<connectionId> (reverse index)
    private final ConcurrentHashMap<String, Set<Long>> modelIndex = new ConcurrentHashMap<>();

    /**
     * Register a new SSE connection. Returns connectionId for subscription binding.
     *
     * NOTE: lifecycle callbacks (onCompletion/onTimeout/onError) are NOT registered here.
     * The controller sets unified callbacks that clean up both NotificationSseService
     * and DataSyncSseRegistry, avoiding the dual-callback overwrite problem where
     * the second registration silently replaces the first.
     */
    public Long registerEmitter(Long userId, Long tenantId, SseEmitter emitter) {
        Long connId;
        do {
            connId = ThreadLocalRandom.current().nextLong(1, ID_LIMIT);
        } while (connections.putIfAbsent(connId, new ConnectionInfo(connId, userId, tenantId, emitter,
                ConcurrentHashMap.newKeySet())) != null);

        log.debug("DataSync: registered connection {} for user {}", connId, userId);
        return connId;
    }

    /**
     * Subscribe a connection to modelCodes. Replaces previous subscription.
     */
    public void subscribe(Long connectionId, Set<String> modelCodes) {
        var local = connections.get(connectionId);
        if (local != null) bind(connectionId,local.tenantId(),local.userId(),modelCodes);
    }

    boolean bind(Long connectionId, Long tenantId, Long userId, Set<String> modelCodes) {
        if (connectionId == null || tenantId == null || userId == null) return false;
        var conn = connections.get(connectionId);
        if (conn == null || !tenantId.equals(conn.tenantId()) || !userId.equals(conn.userId())) return false;
        synchronized (conn) {
            if (connections.get(connectionId) != conn) return false;
            if (conn.modelCodes().equals(modelCodes)) return true;
            unindex(conn);
            conn.modelCodes().addAll(modelCodes);
            for (String model : modelCodes) {
                modelIndex.compute(model, (k, old) -> {
                    Set<Long> ids = old == null ? ConcurrentHashMap.newKeySet() : old;
                    ids.add(connectionId);
                    return ids;
                });
            }
            return true;
        }
    }

    private void unindex(ConnectionInfo conn) {
        for (String model : conn.modelCodes()) {
            modelIndex.computeIfPresent(model, (k, ids) -> {
                ids.remove(conn.connectionId());
                return ids.isEmpty() ? null : ids;
            });
        }
        conn.modelCodes().clear();
    }

    /**
     * Push data change event to all connections subscribed to the given modelCode.
     * Filters by tenantId for isolation.
     */
    public void pushToSubscribers(DataSyncMessage message) {
        Set<Long> connIds = modelIndex.get(message.modelCode());
        if (connIds == null || connIds.isEmpty()) return;

        for (Long connId : connIds) {
            ConnectionInfo conn = connections.get(connId);
            if (conn == null || !conn.modelCodes().contains(message.modelCode())) continue;

            // Tenant isolation
            if (!conn.tenantId().equals(message.tenantId())) continue;

            try {
                conn.emitter().send(SseEmitter.event()
                    .name("data:changed")
                    .data(Map.of(
                        "modelCode", message.modelCode(),
                        "operationType", message.operationType(),
                        "userId", message.userId() != null ? message.userId() : 0
                    )));
            } catch (IOException | IllegalStateException e) {
                log.debug("DataSync: failed to push to connection {}, removing", connId);
                removeConnection(connId);
            }
        }
    }

    /**
     * Remove a connection and clean up all subscriptions.
     * Called by the controller's unified lifecycle callbacks.
     */
    public void removeConnection(Long connId) {
        ConnectionInfo conn = connections.get(connId);
        if (conn == null) return;
        synchronized (conn) {
            if (connections.remove(connId,conn)) unindex(conn);
        }
        log.debug("DataSync: removed connection {}", connId);
    }

    public int getActiveConnectionCount() {
        return connections.size();
    }
}

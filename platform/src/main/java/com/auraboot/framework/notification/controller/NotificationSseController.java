package com.auraboot.framework.notification.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.datasync.DataSyncSseRegistry;
import com.auraboot.framework.notification.service.NotificationQueryService;
import com.auraboot.framework.notification.service.NotificationSseService;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.Map;

/**
 * REST controller for Server-Sent Events (SSE) notification streaming.
 * Provides real-time notification updates to connected clients.
 *
 * @since 5.2.0
 */
@Slf4j
@RestController
@RequestMapping("/api/notifications")
@RequiredArgsConstructor
@AuthenticatedAccess("SSE stream scoped to the caller's own notification subscriptions (MetaContext userId)")
public class NotificationSseController {

    private final NotificationSseService notificationSseService;
    private final NotificationQueryService notificationQueryService;
    private final DataSyncSseRegistry dataSyncSseRegistry;

    /**
     * Establish SSE connection for notification updates.
     * GET /api/notifications/stream
     *
     * Events sent:
     * - "connected": Connection established confirmation
     * - "unread-count": Updated unread notification count
     * - "heartbeat": Keep-alive ping (every 30 seconds)
     * - "data-sync-connected": ConnectionId for data sync subscription binding
     * - "data:changed": Real-time data change notifications (via DataSyncSseRegistry)
     */
    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream() {
        Long userId = MetaContext.getCurrentUserId();
        Long tenantId = MetaContext.getCurrentTenantId();
        log.debug("SSE stream requested by user {}", userId);

        SseEmitter emitter = notificationSseService.subscribe(userId);

        // Register for data sync and get connectionId
        Long connectionId;
        try {
            connectionId = dataSyncSseRegistry.registerEmitter(userId, tenantId, emitter);
        } catch (RuntimeException failed) {
            notificationSseService.removeEmitter(userId, emitter);
            throw failed;
        }

        // Set unified lifecycle callbacks that clean up BOTH services.
        // SseEmitter only keeps the last callback per type, so we must set them
        // in one place after all registrations are done.
        Runnable cleanup = () -> {
            notificationSseService.removeEmitter(userId, emitter);
            dataSyncSseRegistry.removeConnection(connectionId);
            log.debug("SSE connection cleaned up for user {}, connectionId {}", userId, connectionId);
        };
        emitter.onCompletion(cleanup);
        emitter.onTimeout(cleanup);
        emitter.onError(e -> {
            log.debug("SSE connection error for user {}: {}", userId, e.getMessage());
            cleanup.run();
        });

        // Send initial unread count immediately after connection
        try {
            int unreadCount = notificationQueryService.getUnreadCount(userId);
            notificationSseService.sendInitialCount(emitter, unreadCount);
            // Send connectionId for data sync subscription binding
            emitter.send(SseEmitter.event()
                    .name("data-sync-connected")
                    .data(Map.of("connectionId", connectionId)));
        } catch (RuntimeException e) {
            cleanup.run();
            // A fourth tab can retire this emitter while the initial query is running.
            if (!(e instanceof IllegalStateException) || !notificationSseService.wasEvicted(emitter)) throw e;
        } catch (IOException e) {
            cleanup.run();
            emitter.completeWithError(e);
        }

        return emitter;
    }
}

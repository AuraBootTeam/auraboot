package com.auraboot.framework.notification.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.notification.mapper.NotificationMapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class NotificationPeerRelayTest {
    @Test
    void refreshesOnlyTheSubscribedTenantWithoutEchoAndCleansUpOutsideRequest() {
        var redis = mock(StringRedisTemplate.class);
        var mapper = mock(NotificationMapper.class);
        var connections = spy(new NotificationSseServiceImpl());
        var relay = new NotificationPeerRelay(redis, mapper, connections);
        MetaContext.setContext(42L, 7L, "user", "name");
        try {
            var emitter = connections.subscribe(7L);
            connections.pushUnreadCount(7L, 1);
            var signal = ArgumentCaptor.forClass(String.class);
            verify(redis).convertAndSend(eq(NotificationPeerRelay.CHANNEL), signal.capture());
            relay.receive(signal.getValue());
            relay.receive("other:41:7");
            relay.receive("other:42:8");
            relay.receive("other:bad:7");
            verifyNoInteractions(mapper);
            when(mapper.countUnread(42L, 7L)).thenReturn(9);
            relay.receive("other:42:7");
            verify(connections).sendLocal(new NotificationSseServiceImpl.Audience(42L, 7L), 9);
            verifyNoMoreInteractions(redis);
            MetaContext.clear();
            connections.removeEmitter(7L, emitter);
            assertEquals(0, connections.getTotalActiveConnections());
        } finally {
            MetaContext.clear();
        }
    }

    @Test
    void noLocalSubscriberAndRollbackDoNotLeakUncommittedSignals() {
        var redis = mock(StringRedisTemplate.class);
        var connections = new NotificationSseServiceImpl();
        new NotificationPeerRelay(redis, mock(NotificationMapper.class), connections);
        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            connections.notifyPeers(1L, 7L);
            verifyNoInteractions(redis);
            TransactionSynchronizationManager.getSynchronizations().forEach(sync -> sync.afterCommit());
            verify(redis).convertAndSend(eq(NotificationPeerRelay.CHANNEL), endsWith(":1:7"));
        } finally {
            TransactionSynchronizationManager.clear();
        }
    }

    @Test
    void reconnectReconcilesOnlyLiveSubscribersInBoundedBatchesAndCoalescesSignals() {
        var redis = mock(StringRedisTemplate.class);
        var mapper = mock(NotificationMapper.class);
        var service = new NotificationSseServiceImpl();
        var relay = new NotificationPeerRelay(redis, mapper, service);
        try {
            for (long i = 1; i <= 33; i++) {
                MetaContext.setContext(42L, i, "operator", "operator");
                service.subscribe(i);
            }
            MetaContext.clear();
            relay.onChannelSubscribed(new byte[0], 1);
            relay.onChannelSubscribed(new byte[0], 1);
            verifyNoInteractions(mapper);
            relay.reconcile();
            verify(mapper, times(32)).countUnread(eq(42L), anyLong());
            relay.reconcile();
            relay.reconcile();
            verify(mapper, times(33)).countUnread(eq(42L), anyLong());
            relay.requestRefresh();
            relay.reconcile();
            verify(mapper, times(65)).countUnread(eq(42L), anyLong());
            verifyNoInteractions(redis);
            assertNull(MetaContext.snapshot());
        } finally {
            MetaContext.clear();
        }
    }
}

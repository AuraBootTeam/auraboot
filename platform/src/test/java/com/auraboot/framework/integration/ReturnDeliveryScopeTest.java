package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import com.auraboot.framework.plugin.mapper.PluginRecordMapper;
import org.springframework.context.ApplicationEventPublisher;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

class ReturnDeliveryScopeTest {
    private final OutboxEventMapper outbox = mock(OutboxEventMapper.class);
    private final ReliableIntegrationAccessorImpl accessor =
            new ReliableIntegrationAccessorImpl(outbox, null, null, null,
                    mock(ApplicationEventPublisher.class), mock(PluginRecordMapper.class));

    @AfterEach void clear() {
        MetaContext.clear();
        TransactionSynchronizationManager.clear();
    }

    @Test void rejectsInvalidScopesBeforeQuerying() {
        MetaContext.setSystemTenantContext(7L);
        assertThrows(SecurityException.class, () -> accessor.pendingReturnDeliveries(7L, "wh", null));
        TransactionSynchronizationManager.setActualTransactionActive(true);
        assertThrows(SecurityException.class, () -> accessor.pendingReturnDeliveries(8L, "wh", null));
        assertThrows(IllegalArgumentException.class, () -> accessor.pendingReturnDeliveries(7L, null, "ret"));
        assertThrows(IllegalArgumentException.class, () -> accessor.pendingReturnDeliveries(7L, "wh", "ret/other"));
        verifyNoInteractions(outbox);
    }

    @Test void forwardsWarehouseAndOptionalDocumentWithinTransaction() {
        MetaContext.setSystemTenantContext(7L);
        TransactionSynchronizationManager.setActualTransactionActive(true);
        accessor.pendingReturnDeliveries(7L, "wh", null);
        accessor.pendingReturnDeliveries(7L, "wh", "ret");
        verify(outbox).pendingReturnDeliveries(7L, "wh", null);
        verify(outbox).pendingReturnDeliveries(7L, "wh", "ret");
        verifyNoMoreInteractions(outbox);
    }
}

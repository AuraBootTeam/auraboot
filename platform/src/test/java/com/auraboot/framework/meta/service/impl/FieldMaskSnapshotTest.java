package com.auraboot.framework.meta.service.impl;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.entity.FieldMaskConfig;
import com.auraboot.framework.meta.mapper.FieldMaskConfigMapper;

import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;

class FieldMaskSnapshotTest {
    @Test
    void oldSnapshotNeverPopulatesSharedCacheAndWritesEvictOnlyOnCommit() {
        var cache = mock(FieldMaskConfigCacheService.class);
        var mapper = mock(FieldMaskConfigMapper.class);
        var service = new FieldMaskServiceImpl(mapper, null, null, cache);
        var rule = new FieldMaskConfig();
        when(mapper.findByModelCode(any(), eq("orders"))).thenReturn(List.of(rule));
        MetaContext.setContext(11L, 1L, "test", "test");
        TransactionSynchronizationManager.initSynchronization();
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            assertEquals(List.of(rule), service.getEnabledConfigs("orders"));
            service.evictCache("orders");
            verifyNoInteractions(cache);
            for (var action : TransactionSynchronizationManager.getSynchronizations())
                action.afterCommit();
            verify(cache).evict("orders");
        } finally {
            MetaContext.clear();
            TransactionSynchronizationManager.clearSynchronization();
            TransactionSynchronizationManager.setActualTransactionActive(false);
        }
        service.getEnabledConfigs("orders");
        verify(cache).getEnabledConfigs(eq("orders"), any());
    }
}

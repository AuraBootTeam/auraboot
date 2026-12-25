package com.auraboot.framework.meta.service.impl;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.entity.FieldMaskConfig;
import com.auraboot.framework.meta.mapper.FieldMaskConfigMapper;

import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;
import java.util.Map;

class FieldMaskSnapshotTest {
    @Test
    void batchUsesDetailConfigurationOnceAndRereadsItOnTheNextCall() {
        var cache = mock(FieldMaskConfigCacheService.class);
        var mapper = mock(FieldMaskConfigMapper.class);
        var service = new FieldMaskServiceImpl(mapper, null, null, cache);
        var rule = new FieldMaskConfig();
        rule.setApplyToDetail(true);
        rule.setApplyToList(false);
        rule.setFieldCode("name");
        rule.setMaskType("full");
        when(mapper.findByModelCode(11L, "orders")).thenReturn(List.of(rule), List.of());
        MetaContext.setContext(11L, 1L, "test", "test");
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            var rows = List.<Map<String,Object>>of(Map.of("pid", "a", "name", "ABC"), Map.of("pid", "b", "name", "XYZ"));
            var masked = service.applyMaskingForDetails("orders", rows, 1L);
            assertEquals(List.of(Map.of("pid", "a", "name", "***"), Map.of("pid", "b", "name", "***")), masked);
            verify(mapper).findByModelCode(11L, "orders");
            assertEquals(rows, service.applyMaskingForDetails("orders", rows, 1L));
            verify(mapper, times(2)).findByModelCode(11L, "orders");
            verifyNoInteractions(cache);
        } finally {
            MetaContext.clear();
            TransactionSynchronizationManager.setActualTransactionActive(false);
        }
    }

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

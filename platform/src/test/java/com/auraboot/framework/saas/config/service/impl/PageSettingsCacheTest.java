package com.auraboot.framework.saas.config.service.impl;

import com.auraboot.framework.saas.config.entity.SystemConfigEntity;
import com.auraboot.framework.saas.config.mapper.SystemConfigMapper;
import com.auraboot.framework.saas.constant.SystemConfigKeys;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class PageSettingsCacheTest {
    @Test void oneBatchPerGenerationAndNoNegativeCacheForOtherKeys() {
        var mapper = mock(SystemConfigMapper.class);
        var service = new SystemConfigServiceImpl(mapper);
        when(mapper.findPageSettings(anyList())).thenAnswer(call -> {
            List<String> keys = call.getArgument(0);
            assertThat(keys).hasSize(8).contains(SystemConfigKeys.SYSTEM_INITIALIZED, SystemConfigKeys.SYSTEM_MODE,
                    SystemConfigKeys.SYSTEM_DEFAULT_TENANT_ID);
            return keys.stream().map(key -> {
                var row = new SystemConfigEntity();
                row.setConfigKey(key);
                row.setConfigValue("true");
                return row;
            }).toList();
        });
        service.preloadPageSettings();
        service.preloadPageSettings();
        assertThat(service.isInitialized()).isTrue();
        verify(mapper).findPageSettings(anyList());
        verify(mapper, never()).findByKey(anyString());
        service.evictCache();
        service.preloadPageSettings();
        verify(mapper, times(2)).findPageSettings(anyList());
        assertThat(service.get("unrelated")).isEmpty();
        verify(mapper).findByKey("unrelated");
    }

    @Test void rollbackNeverPublishesUncommittedSettingsAndCommitForcesReadThrough() {
        var mapper = mock(SystemConfigMapper.class);
        var service = new SystemConfigServiceImpl(mapper);
        var row = new SystemConfigEntity();
        var key = SystemConfigKeys.SYSTEM_INITIALIZED;
        row.setConfigKey(key);
        row.setConfigValue("false");
        when(mapper.findByKey(key)).thenReturn(row);
        assertThat(service.isInitialized()).isFalse();
        for (boolean commit : List.of(false, true)) {
            org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
            try {
                service.set(key, "true");
                assertThat(service.isInitialized()).isTrue();
                if (commit) org.springframework.transaction.support.TransactionSynchronizationUtils.triggerAfterCommit();
            } finally {
                org.springframework.transaction.support.TransactionSynchronizationManager.clear();
            }
            assertThat(service.isInitialized()).isEqualTo(commit);
        }
    }

    @Test void deploymentPropertiesCannotBeCreatedAsBusinessSettings() {
        var mapper = mock(SystemConfigMapper.class);
        var service = new SystemConfigServiceImpl(mapper);
        org.junit.jupiter.api.Assertions.assertThrows(com.auraboot.framework.exception.BusinessException.class,
                () -> service.initialize("aura.runtime.topology", "cluster", "system", "string", "", false));
        verifyNoInteractions(mapper);
    }
}

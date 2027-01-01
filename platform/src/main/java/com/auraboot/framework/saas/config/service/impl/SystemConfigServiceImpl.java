package com.auraboot.framework.saas.config.service.impl;

import com.auraboot.framework.common.util.UlidGenerator;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.saas.config.entity.SystemConfigEntity;
import com.auraboot.framework.saas.config.mapper.SystemConfigMapper;
import com.auraboot.framework.saas.config.service.SystemConfigService;
import com.auraboot.framework.saas.constant.SaasKernelErrorCode;
import com.auraboot.framework.saas.constant.SystemConfigKeys;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

@Service
@RequiredArgsConstructor
public class SystemConfigServiceImpl implements SystemConfigService {

    private final SystemConfigMapper systemConfigMapper;

    private final Map<String, String> cache = new ConcurrentHashMap<>();
    private static final java.util.List<String> PAGE_KEYS = java.util.List.of(
            SystemConfigKeys.SYSTEM_INITIALIZED, SystemConfigKeys.SYSTEM_MODE, SystemConfigKeys.SYSTEM_DEFAULT_TENANT_ID,
            SystemConfigKeys.SYSTEM_USER_REGISTRATION_POLICY, SystemConfigKeys.SYSTEM_TENANT_PROVISIONING_POLICY,
            SystemConfigKeys.SYSTEM_PARTY_CREATION_POLICY, SystemConfigKeys.SYSTEM_PARTY_INVITATION_ENABLED,
            SystemConfigKeys.SYSTEM_ACTOR_SWITCH_ENABLED);
    private final Object pageLoad = new Object();
    private volatile long cacheExpiry = 0;
    private volatile long cacheGeneration;
    private static final long CACHE_TTL_MS = 60_000;

    @Override
    public Optional<String> get(String key) {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            return Optional.ofNullable(systemConfigMapper.findByKey(key)).map(SystemConfigEntity::getConfigValue);
        }
        String cached = getCached(key);
        if (cached != null) {
            return Optional.of(cached);
        }
        long epoch = cacheGeneration;
        SystemConfigEntity entity = systemConfigMapper.findByKey(key);
        if (entity == null) {
            return Optional.empty();
        }
        synchronized (this) {
            if (cacheGeneration == epoch && entity.getConfigValue() != null) cache.put(key, entity.getConfigValue());
        }
        return Optional.ofNullable(entity.getConfigValue());
    }

    @Override
    public String getOrDefault(String key, String defaultValue) {
        return get(key).orElse(defaultValue);
    }

    @Override
    public boolean getBoolean(String key, boolean defaultValue) {
        return get(key).map(Boolean::parseBoolean).orElse(defaultValue);
    }

    @Override
    public long getLong(String key, long defaultValue) {
        return get(key).map(Long::parseLong).orElse(defaultValue);
    }

    @Override
    @Transactional
    public void set(String key, String value) {
        requireRegistered(key);
        SystemConfigEntity entity = systemConfigMapper.findByKey(key);
        if (entity == null) {
            throw new BusinessException(
                SaasKernelErrorCode.CONFIG_KEY_NOT_FOUND.getMessage() + ": " + key
            );
        }
        if (Boolean.TRUE.equals(entity.getIsReadonly())) {
            throw new BusinessException(
                SaasKernelErrorCode.CONFIG_READONLY.getMessage() + ": " + key
            );
        }
        entity.setConfigValue(value);
        entity.setUpdatedAt(Instant.now());
        systemConfigMapper.updateById(entity);
        invalidateAfterCommit();
    }

    @Override
    @Transactional
    public void initialize(String key, String value, String scope, String valueType,
                           String description, boolean readonly) {
        requireRegistered(key);
        SystemConfigEntity existing = systemConfigMapper.findByKey(key);
        if (existing != null) {
            if (!value.equals(existing.getConfigValue())) {
                existing.setConfigValue(value);
                existing.setUpdatedAt(Instant.now());
                systemConfigMapper.updateById(existing);
            }
            invalidateAfterCommit();
            return;
        }
        SystemConfigEntity entity = new SystemConfigEntity();
        entity.setPid(UlidGenerator.generate());
        entity.setConfigScope(scope);
        entity.setConfigKey(key);
        entity.setConfigValue(value);
        entity.setValueType(valueType);
        entity.setDescription(description);
        entity.setIsReadonly(readonly);
        entity.setCreatedAt(Instant.now());
        entity.setUpdatedAt(Instant.now());
        systemConfigMapper.insert(entity);
        invalidateAfterCommit();
    }

    private static void requireRegistered(String key) {
        if (key == null || !SystemConfigKeys.REGISTERED.contains(key)) {
            throw new BusinessException(SaasKernelErrorCode.CONFIG_KEY_NOT_FOUND.getMessage());
        }
    }

    private void invalidateAfterCommit() {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            evictCache();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCommit() {
                evictCache();
            }
        });
    }

    @Override
    public boolean isInitialized() {
        return getBoolean(SystemConfigKeys.SYSTEM_INITIALIZED, false);
    }

    @Override
    public void preloadPageSettings() {
        if (org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()) return;
        refreshExpiry();
        if (cache.keySet().containsAll(PAGE_KEYS)) return;
        synchronized (pageLoad) {
            // Keep the normal TTL and default-value rules. Absent rows are never negative-cached.
            long epoch = cacheGeneration;
            if (cache.keySet().containsAll(PAGE_KEYS)) return;
            var rows = systemConfigMapper.findPageSettings(PAGE_KEYS);
            synchronized (this) {
                if (epoch != cacheGeneration) return;
                for (var row : rows) {
                    if (row.getConfigValue() != null) cache.putIfAbsent(row.getConfigKey(), row.getConfigValue());
                }
            }
        }
    }

    @Override
    public synchronized void evictCache() {
        cacheGeneration++;
        cache.clear();
        cacheExpiry = 0;
    }

    private String getCached(String key) {
        refreshExpiry();
        return cache.get(key);
    }

    private void refreshExpiry() {
        if (System.currentTimeMillis() <= cacheExpiry) return;
        synchronized (this) {
            if (System.currentTimeMillis() > cacheExpiry) {
                cacheGeneration++;
                cache.clear();
                cacheExpiry = System.currentTimeMillis() + CACHE_TTL_MS;
            }
        }
    }
}

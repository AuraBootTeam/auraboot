package com.auraboot.framework.application.config;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.auraboot.framework.application.cache.BroadcastableCaffeineCacheManager;
import com.auraboot.framework.application.cache.CacheEvictPublisher;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.cache.CacheManager;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;

import java.time.Duration;
import java.util.Arrays;

/**
 * 缓存配置类
 * 
 * 为系统提供缓存管理器，支持以下缓存区域：
 * - dictData: 字典数据缓存
 * - namedQueries: 命名查询缓存
 * - queryStatistics: 查询统计缓存
 * - cascadeDict: 级联字典缓存
 * - cascadeTree: 级联字典树缓存
 * - effectivePermissions: 有效权限缓存
 * - permissionCheck: 权限检查缓存
 * - userPermissions: 用户权限缓存
 * - rolePermissions: 角色权限缓存
 * - userRoles: 用户角色缓存
 */
@Configuration
@EnableCaching
public class CacheConfig {

    /**
     * 配置缓存管理器
     *
     * Caffeine 本地缓存；多实例部署时（Redis 已配置）本地失效事件经
     * {@link CacheEvictPublisher} 广播到其它实例，避免最长 30 分钟的跨实例
     * 陈旧窗口。单实例（无 Redis）时 broadcaster 为 null，行为与原实现一致。
     *
     * @return CacheManager 缓存管理器实例
     */
    @Bean
    @Primary
    public BroadcastableCaffeineCacheManager cacheManager(ObjectProvider<CacheEvictPublisher> cacheEvictPublisher) {
        BroadcastableCaffeineCacheManager cacheManager =
            new BroadcastableCaffeineCacheManager(cacheEvictPublisher.getIfAvailable());
        cacheManager.setCaffeine(Caffeine.newBuilder()
            .maximumSize(10_000)
            .expireAfterWrite(Duration.ofMinutes(30))
            .recordStats());

        // Pre-create cache regions
        cacheManager.setCacheNames(Arrays.asList(
            // Dict caches
            "dictData",
            "cascadeDict",
            "cascadeTree",

            // Query caches
            "namedQuery",
            "namedQueries",
            "secureQuery",

            // Permission caches (Legacy)

            // Permission projection caches
            "fieldMaskConfig",                                // FieldMaskServiceImpl @CacheEvict; absent here = saveConfig/deleteConfig threw "Cannot find cache" in prod (caught 2026-06-19 by the cache-name audit + FieldMaskServiceImpl coverage IT)

            // Data domain (row-level domain isolation) — DataDomainServiceImpl uses
            // @Cacheable/@CacheEvict("userDataDomainIds"). Omitting it from this fixed
            // setCacheNames list made EVERY domain mutation (create/update/delete/assignUser)
            // and domain filtering throw "Cannot find cache named 'userDataDomainIds'" in
            // production. Caught 2026-06-19 by the DataDomainServiceImpl coverage IT (the
            // class sat at ~7% line coverage, hiding the bug).
            "userDataDomainIds",

            // Model metadata caches
            "modelDefinitions",

            // Field metadata caches
            "metaField",

            // Model field binding caches
            "modelFieldBindings",

            // ViewModel caches
            "viewModelFields",
            "viewModelSummary",

            // DSL projection caches

            // Data permission caches (row filters are intentionally uncached: #1602)
            "dataPermissionMaskRules",

            // Command execution caches (N+1 optimization)
            "commandDefinitions",
            "bindingRules",
            "stateGraphDefinitions"
        ));

        cacheManager.setAllowNullValues(false);

        // Keep only revisioned metadata longer. Legacy entries retain the default TTL.
        for (String name : java.util.List.of("dictData", "catalogDictData", "modelFieldBindings")) {
            cacheManager.registerCustomCache(name, Caffeine.newBuilder().maximumSize(10_000)
                    .expireAfter(com.github.benmanes.caffeine.cache.Expiry.creating(
                            (Object key, Object value) -> key.toString().matches("[0-9]+:v[0-9]+:.*")
                                    ? Duration.ofHours(2) : Duration.ofMinutes(30)))
                    .recordStats().build());
        }
        return cacheManager;
    }

    /**
     * Dedicated cache manager for security-sensitive permission data.
     *
     * <p>Uses a shorter 5-minute TTL to ensure that permission changes (role assignments,
     * data scope updates) take effect promptly. Security-sensitive caches must not linger
     * for the global 30-minute TTL.
     *
     * <p>Caches that use this manager:
     * <ul>
     *   <li>{@code dataScopeCondition} — resolved data scope per member/resource/action</li>
     *   <li>{@code permission-catalog} — tenant permission-code catalog (negative lookups included)</li>
     *   <li>{@code user-role-snapshots} — tenant user-role assignments</li>
     *   <li>{@code role-permission-snapshots} — effective grants for a role and date</li>
     *   <li>{@code baseline-role-snapshots} — implicit tenant-member baseline role</li>
     *   <li>{@code user-permissions} — effective user permission snapshot</li>
     * </ul>
     */
    @Bean
    public BroadcastableCaffeineCacheManager permissionCacheManager(
            ObjectProvider<CacheEvictPublisher> cacheEvictPublisher) {
        BroadcastableCaffeineCacheManager cacheManager =
            new BroadcastableCaffeineCacheManager(cacheEvictPublisher.getIfAvailable());
        cacheManager.setCaffeine(Caffeine.newBuilder()
                .maximumSize(5_000)
                .expireAfterWrite(Duration.ofMinutes(5))
                .recordStats());
        cacheManager.setCacheNames(Arrays.asList(
                "dataScopeCondition",
                "conditionGuards",
                "permission-catalog",
                "user-role-snapshots",
                "role-permission-snapshots",
                "baseline-role-snapshots",
                "user-permissions"
        ));
        cacheManager.setAllowNullValues(false);
        return cacheManager;
    }

    /**
     * 配置Jackson ObjectMapper
     * 
     * 用于JSON序列化和反序列化，特别是在DSL投影过程中
     * 处理extension字段的JSONB数据
     * 
     * @return ObjectMapper JSON处理器实例
     */
    @Bean
    @Primary
    public ObjectMapper objectMapper() {
        ObjectMapper mapper = new ObjectMapper();
        
        // 注册Java 8时间模块
        mapper.registerModule(new JavaTimeModule());
        
        // 禁用将日期写为时间戳
        mapper.disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
        
        // 忽略未知属性
        mapper.configure(com.fasterxml.jackson.databind.DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
        
        return mapper;
    }
}

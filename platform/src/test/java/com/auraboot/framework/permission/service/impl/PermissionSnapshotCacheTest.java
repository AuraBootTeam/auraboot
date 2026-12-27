package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.engine.evaluator.RolePermissionEvaluator;
import com.auraboot.framework.permission.engine.model.EvaluationVerdict;
import com.auraboot.framework.permission.service.DomainCommandAuthorization;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.entity.UserRole;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.auraboot.framework.rbac.mapper.RolePermissionMapper;
import com.auraboot.framework.rbac.mapper.UserRoleMapper;
import com.auraboot.framework.rbac.service.MemberRoleContributor;
import com.github.benmanes.caffeine.cache.Caffeine;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.cache.caffeine.CaffeineCacheManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;

/** Unit coverage for cache keys, negative entries, invalidation, and concurrent miss collapse. */
@ExtendWith(MockitoExtension.class)
class PermissionSnapshotCacheTest {

    @AfterEach
    void noTransactionIsLeftOnTheThread() {
        TransactionSynchronizationManager.clear();
    }

    @Mock
    private PermissionMapper permissionMapper;
    @Mock
    private UserRoleMapper userRoleMapper;
    @Mock
    private RolePermissionMapper rolePermissionMapper;
    @Mock
    private RoleMapper roleMapper;

    private PermissionSnapshotCache cache;
    private final java.util.concurrent.atomic.AtomicLong ticker = new java.util.concurrent.atomic.AtomicLong();

    @BeforeEach
    void setUp() {
        CaffeineCacheManager manager = new CaffeineCacheManager(
                PermissionSnapshotCache.PERMISSION_CATALOG_CACHE,
                PermissionSnapshotCache.USER_ROLE_CACHE,
                PermissionSnapshotCache.ROLE_PERMISSION_CACHE,
                PermissionSnapshotCache.BASELINE_ROLE_CACHE,
                PermissionSnapshotCache.EFFECTIVE_PERMISSION_CACHE);
        manager.setCaffeine(Caffeine.newBuilder()
                .maximumSize(1_000)
                .ticker(ticker::get)
                .expireAfterWrite(Duration.ofMinutes(5)));
        manager.setAllowNullValues(false);
        cache = new PermissionSnapshotCache(
                permissionMapper, userRoleMapper, rolePermissionMapper, roleMapper, List.of(), manager);
    }

    @Test
    void writableAliasDecisionLoadsOnceAndSeesChangedDefinitionsOnNextCheck() {
        var service = org.mockito.Mockito.mock(UserPermissionService.class);
        var evaluator = new RolePermissionEvaluator(service);
        var domains = new DomainCommandAuthorization(cache, rolePermissionMapper);
        org.springframework.test.util.ReflectionTestUtils.setField(evaluator, "snapshots", cache);
        org.springframework.test.util.ReflectionTestUtils.setField(evaluator, "domains", domains);
        var aliases = List.of("stock:read", "stock.read", "model.stock.read");
        when(permissionMapper.findResolvableDomainDefinitions(100L)).thenReturn(List.of());
        when(permissionMapper.findLatestByCodes(100L, aliases))
                .thenReturn(List.of(permission(901L, "stock.read"))).thenReturn(List.of());
        when(service.firstGrantedAlias(1L, aliases, domains)).thenAnswer(call -> {
            assertThat(cache.hasDomainModel(100L, "stock")).isFalse();
            return aliases.stream().filter(code -> cache.resolvePermissionId(100L, code) != null)
                    .findFirst().orElse(null);
        });
        MetaContext.setContext(100L, 1L, "actor", "actor");
        MetaContext.setMemberId(5L);
        var user = org.mockito.Mockito.mock(com.auraboot.framework.auth.dto.CustomUserDetails.class);
        when(user.getUserId()).thenReturn(1L);
        var stamp = new com.auraboot.framework.auth.service.LoginGeneration.Stamp(100, 1, 1, 1, 1, 1);
        when(user.getAccessStamp()).thenReturn(stamp);
        var security = org.springframework.security.core.context.SecurityContextHolder.getContext();
        security.setAuthentication(new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(user, null));
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(TransactionDefinition.ISOLATION_SERIALIZABLE);
        try {
            assertThat(evaluator.evaluate(5L, "stock", "read").verdict()).isEqualTo(EvaluationVerdict.ALLOW);
            assertThat(evaluator.evaluate(5L, "stock", "read").verdict()).isEqualTo(EvaluationVerdict.DENY);
            verify(permissionMapper, times(2)).findResolvableDomainDefinitions(100L);
            verify(permissionMapper, times(2)).findLatestByCodes(100L, aliases);
            verify(permissionMapper, never()).findResolvableDefinitions(any());
            verify(permissionMapper, never()).findByTenantIdAndCode(any(), any());
            TransactionSynchronizationManager.setActualTransactionActive(false);
            when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission(901L, "stock.read")));
            assertThat(cache.resolvePermissionId(100L, "stock.read")).isEqualTo(901L);
            TransactionSynchronizationManager.setActualTransactionActive(true);
            assertThat(cache.shouldBatchWritableAliases()).isFalse();
            assertThat(evaluator.evaluate(5L, "stock", "read").verdict()).isEqualTo(EvaluationVerdict.ALLOW);
            verify(permissionMapper).findResolvableDefinitions(100L);
            verify(permissionMapper, times(2)).findLatestByCodes(100L, aliases);
            when(user.getAccessStamp()).thenReturn(new com.auraboot.framework.auth.service.LoginGeneration.Stamp(100, 1, 1, 1, 2, 1));
            assertThat(cache.shouldBatchWritableAliases()).isTrue();
        } finally {
            org.springframework.security.core.context.SecurityContextHolder.clearContext();
            TransactionSynchronizationManager.clear();
            MetaContext.clear();
        }
    }

    @Test
    void backgroundWriteChecksCurrentDomainsWithoutLoadingOrPublishingTheTenantCatalog() {
        var read = permission(901L, "example.cap.read");
        read.setResourceType("operation");
        read.setResourceCode("example");
        read.setAction("read");
        read.setExtension(Map.of("domainModels", Map.of("example_record", List.of("read"))));
        when(permissionMapper.findResolvableDomainDefinitions(100L)).thenReturn(List.of(read), List.of());
        when(permissionMapper.findResolvableDomainDefinitions(200L)).thenReturn(List.of());
        beginTransaction(false, TransactionDefinition.ISOLATION_READ_COMMITTED);
        try {
            assertThat(cache.hasDomainModel(100L, "example_record")).isTrue();
            assertThat(cache.hasDomainModel(200L, "example_record")).isFalse();
            assertThat(cache.hasDomainModel(100L, "example_record")).isFalse();
            verify(permissionMapper, times(2)).findResolvableDomainDefinitions(100L);
            verify(permissionMapper, never()).findResolvableDefinitions(any());
        } finally {
            TransactionSynchronizationManager.clear();
        }
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of());
        assertThat(cache.hasDomainModel(100L, "example_record")).isFalse();
        verify(permissionMapper).findResolvableDefinitions(100L);
    }

    @Test
    void ordinaryReadCodesAreScopedToModelTenantAndPhysicalSnapshot() {
        var read = permission(901L, "example.cap.read");
        read.setResourceType("operation"); read.setResourceCode("example"); read.setAction("read");
        read.setExtension(Map.of("domainModels", Map.of("example_record", List.of("read"))));
        when(permissionMapper.findResolvableDomainDefinitions(100L)).thenReturn(List.of(read), List.of());
        when(permissionMapper.findResolvableDomainDefinitions(200L)).thenReturn(List.of());
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            var codes = cache.withFreshReads(() -> cache.resourcePermissionCodes(100L, "example_record", "read"));
            assertThat(codes).containsExactly("example.cap.read");
            assertThat(cache.withFreshReads(() -> cache.resourcePermissionCodes(100L, "example_record", "read")))
                    .isSameAs(codes);
            assertThat(cache.withFreshReads(() -> cache.resourcePermissionCodes(100L, "example_record", "delete"))).isEmpty();
            assertThat(cache.withFreshReads(() -> cache.hasDomainModel(100L, "example_record"))).isTrue();
            assertThat(cache.withFreshReads(() -> cache.hasDomainModel(100L, "other"))).isFalse();
            assertThat(cache.withFreshReads(() -> cache.hasDomainModel(200L, "example_record"))).isFalse();
        } finally {
            TransactionSynchronizationManager.clear();
        }
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            assertThat(cache.withFreshReads(() -> cache.hasDomainModel(100L, "example_record"))).isFalse();
            assertThat(cache.withFreshReads(() -> cache.resourcePermissionCodes(100L, "example_record", "read")))
                    .doesNotContain("example.cap.read");
        } finally {
            TransactionSynchronizationManager.clear();
        }
    }

    @Test
    void domainOwnershipReplacesModelGrantsWithoutChangingOtherProducts() {
        var read = permission(901L, "example.cap.read");
        read.setResourceType("operation"); read.setResourceCode("example"); read.setAction("read");
        read.setExtension(Map.of("domainModels", Map.of("example_record", List.of("read"))));
        var write = permission(902L, "example.cap.write");
        write.setResourceType("operation"); write.setResourceCode("example"); write.setAction("write");
        write.setExtension(Map.of("domainModels", Map.of("example_record", List.of("read", "create", "update"))));
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(read, write));
        assertThat(cache.resourcePermissionCodes(100L, "example_record", "read")).containsExactly("example.cap.read");
        assertThat(cache.resourcePermissionCodes(100L, "example_record", "create")).containsExactly("example.cap.write");
        assertThat(cache.resourcePermissionCodes(100L, "example_record", "delete")).isEmpty();
        assertThat(cache.hasDomainModel(100L, "example_record")).isTrue();
        assertThat(cache.hasDomainModel(100L, "unrelated")).isFalse();
        assertThat(cache.domainPermissionAlternatives(100L, "example.cap.read")).containsExactly("example.cap.read", "example.cap.write");
        assertThat(cache.domainPermissionAlternatives(100L, "example.cap.write")).containsExactly("example.cap.write");
        assertThat(cache.resourcePermissionCodes(100L, "unrelated", "read")).containsExactly("unrelated:read", "unrelated.read", "model.unrelated.read");
    }

    @Test
    void internalMutationUsesTheAuthorizedDomainWhileStandaloneCrudKeepsItsOwnMinimum() {
        var write = permission(901L, "example.cap.write");
        write.setResourceType("operation"); write.setResourceCode("example"); write.setAction("write");
        write.setExtension(Map.of("domainModels", Map.of("derived", List.of("read"))));
        var manage = permission(902L, "example.cap.manage");
        manage.setResourceType("operation"); manage.setResourceCode("example"); manage.setAction("manage");
        manage.setExtension(Map.of("domainModels", Map.of("derived", List.of("read", "create"))));
        var read = permission(903L, "example.cap.read");
        read.setResourceType("operation"); read.setResourceCode("example"); read.setAction("read");
        read.setExtension(Map.of("domainModels", Map.of("derived", List.of("read"))));
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(read, write, manage));
        assertThat(cache.resourcePermissionCodes(100L, "derived", "create")).containsExactly("example.cap.manage");
        com.auraboot.framework.application.tenant.MetaContext.setContext(100L, 1L, "actor", "actor");
        try {
            com.auraboot.framework.application.tenant.MetaContext.runWithCommandAuthority("example.cap.write", () ->
                assertThat(cache.resourcePermissionCodes(100L, "derived", "create")).containsExactly("example.cap.manage"));
            com.auraboot.framework.application.tenant.MetaContext.runWithCommandPermitPlan("TARGET", null, "root", "root-pid", () ->
                com.auraboot.framework.application.tenant.MetaContext.runWithAuthorizedCommandCode("example:view", () ->
                    com.auraboot.framework.application.tenant.MetaContext.runWithCommandAuthority("example.cap.read", () ->
                        assertThat(cache.resourcePermissionCodes(100L, "derived", "create")).containsExactly("example.cap.manage"))));
            com.auraboot.framework.application.tenant.MetaContext.runWithCommandPermitPlan("TARGET", null, "root", "root-pid", () ->
                com.auraboot.framework.application.tenant.MetaContext.runWithAuthorizedCommandCode("example:convert", () ->
                    com.auraboot.framework.application.tenant.MetaContext.runWithCommandAuthority("example.cap.write", () -> {
                        assertThat(cache.resourcePermissionCodes(100L, "derived", "create")).containsExactly("example.cap.write");
                        assertThat(cache.resourcePermissionCodes(100L, "unrelated", "create")).doesNotContain("example.cap.write");
                    })));
            assertThat(cache.resourcePermissionCodes(100L, "derived", "create")).containsExactly("example.cap.manage");
        } finally { com.auraboot.framework.application.tenant.MetaContext.clear(); }
    }

    @Test
    void hiddenCommandEffectCandidatesNeverLeakFromTheCachedCatalog() {
        var write = permission(901L, "example.cap.write");
        write.setResourceType("operation"); write.setResourceCode("example"); write.setAction("write");
        String child = "crm_customer_request_common";
        write.setExtension(Map.of("domainModels", Map.of("quote_root", List.of("read", "create")),
                "commandEffects", Map.of(child, List.of("read", "create"))));
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(write));
        var ordinary = com.auraboot.framework.permission.engine.evaluator.PermissionCodeCandidates.forResourceAction(child, "create");
        assertThat(cache.resourcePermissionCodes(100L, child, "create")).isEqualTo(ordinary);
        com.auraboot.framework.application.tenant.MetaContext.setContext(100L, 1L, "actor", "actor");
        try {
            com.auraboot.framework.application.tenant.MetaContext.runWithCommandPermitPlan("SELF", null, "quote_root", null, () ->
                com.auraboot.framework.application.tenant.MetaContext.runWithAuthorizedCommandCode("example:create", () ->
                    com.auraboot.framework.application.tenant.MetaContext.runWithCommandAuthority("example.cap.write", () -> {
                        assertThat(cache.resourcePermissionCodes(100L, child, "create")).containsExactly("example.cap.write");
                        assertThat(cache.resourcePermissionCodes(100L, child, "read")).containsExactly("example.cap.write");
                        assertThat(cache.resourcePermissionCodes(100L, child, "delete")).doesNotContain("example.cap.write");
                    })));
            assertThat(cache.resourcePermissionCodes(100L, child, "create")).isEqualTo(ordinary);
        } finally { com.auraboot.framework.application.tenant.MetaContext.clear(); }
        verify(permissionMapper, times(1)).findResolvableDefinitions(100L);
    }

    @Test
    void passiveExpiryRefreshesNegativeCatalogWithoutAnEvent() {
        when(permissionMapper.findResolvableDefinitions(100L))
                .thenReturn(List.of())
                .thenReturn(List.of(permission(50L, "new.permission")));
        assertThat(cache.resolvePermissionId(100L, "new.permission")).isNull();
        ticker.set(Duration.ofMinutes(5).minusNanos(1).toNanos());
        assertThat(cache.resolvePermissionId(100L, "new.permission")).isNull();
        verify(permissionMapper, times(1)).findResolvableDefinitions(100L);
        ticker.incrementAndGet();
        assertThat(cache.resolvePermissionId(100L, "new.permission")).isEqualTo(50L);
        verify(permissionMapper, times(2)).findResolvableDefinitions(100L);
    }

    @Test
    void contributedRolesJoinDirectRolesAndAreCached() {
        MemberRoleContributor contributor = (memberId, tenantId) -> List.of(72L, 71L);
        CaffeineCacheManager manager = new CaffeineCacheManager(
                PermissionSnapshotCache.PERMISSION_CATALOG_CACHE,
                PermissionSnapshotCache.USER_ROLE_CACHE,
                PermissionSnapshotCache.ROLE_PERMISSION_CACHE,
                PermissionSnapshotCache.BASELINE_ROLE_CACHE,
                PermissionSnapshotCache.EFFECTIVE_PERMISSION_CACHE);
        manager.setCaffeine(Caffeine.newBuilder().maximumSize(100));
        manager.setAllowNullValues(false);
        cache = new PermissionSnapshotCache(
                permissionMapper, userRoleMapper, rolePermissionMapper, roleMapper, List.of(contributor), manager);
        UserRole direct = new UserRole();
        direct.setRoleId(71L);
        when(userRoleMapper.findEffectiveByMemberIdAndTenantId(eq(9L), eq(4L), any(LocalDate.class)))
                .thenReturn(List.of(direct));

        assertThat(cache.getUserRoleIds(4L, 8L, 9L)).containsExactly(71L, 72L);
        assertThat(cache.getUserRoleIds(4L, 8L, 9L)).containsExactly(71L, 72L);

        verify(userRoleMapper, times(1))
                .findEffectiveByMemberIdAndTenantId(eq(9L), eq(4L), any(LocalDate.class));
    }

    @Test
    void permissionCatalogLoadsOnceAndIncludesNegativeLookups() {
        Permission permission = permission(50L, "Model.User.Read");
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission));

        assertThat(cache.resolvePermissionId(100L, "model.user.read")).isEqualTo(50L);
        assertThat(cache.resolvePermissionId(100L, "MODEL.USER.READ")).isEqualTo(50L);
        assertThat(cache.resolvePermissionId(100L, "missing.code")).isNull();
        assertThat(cache.resolvePermissionId(100L, "missing.code")).isNull();

        verify(permissionMapper, times(1)).findResolvableDefinitions(100L);
    }

    @Test
    void permissionCodesPreserveCanonicalDatabaseCase() {
        Permission permission = permission(50L, "Model.User.Read");
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission));

        assertThat(cache.resolvePermissionCodes(100L, Set.of(50L)))
                .containsExactly("Model.User.Read");
    }

    @Test
    void permissionCatalogPreservesTheCompleteDefinitionForPolicyEvaluation() {
        Permission permission = permission(50L, "model.user.read");
        permission.setPolicySchema(Map.of("maxRows", Map.of("type", "number")));
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission));

        Permission resolved = cache.resolvePermissionDefinition(100L, "MODEL.USER.READ");

        assertThat(resolved).isSameAs(permission);
        assertThat(resolved.getPolicySchema()).isEqualTo(permission.getPolicySchema());
        verify(permissionMapper, times(1)).findResolvableDefinitions(100L);
    }

    @Test
    void permissionCatalogKeysAreTenantIsolated() {
        Permission tenantOnePermission = permission(50L, "tenant.one.read");
        Permission tenantTwoPermission = permission(60L, "tenant.two.read");
        when(permissionMapper.findResolvableDefinitions(100L))
                .thenReturn(List.of(tenantOnePermission));
        when(permissionMapper.findResolvableDefinitions(200L))
                .thenReturn(List.of(tenantTwoPermission));

        assertThat(cache.resolvePermissionId(100L, "tenant.one.read")).isEqualTo(50L);
        assertThat(cache.resolvePermissionId(100L, "tenant.two.read")).isNull();
        assertThat(cache.resolvePermissionId(200L, "tenant.two.read")).isEqualTo(60L);
        assertThat(cache.resolvePermissionId(200L, "tenant.one.read")).isNull();

        verify(permissionMapper, times(1)).findResolvableDefinitions(100L);
        verify(permissionMapper, times(1)).findResolvableDefinitions(200L);
    }

    @Test
    void permissionCatalogIgnoresDefinitionsOwnedByOtherTenants() {
        // Regression: the catalog used to load every tenant's definitions globally and
        // resolve a code to the globally newest row, silently invalidating role bindings
        // that referenced the caller-tenant row. Only the caller-tenant row may resolve.
        Permission foreign = permission(51L, "model.org_position.read");
        foreign.setTenantId(999L);
        Permission own = permission(50L, "model.org_position.read");
        own.setTenantId(100L);
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(own, foreign));

        assertThat(cache.resolvePermissionId(100L, "model.org_position.read")).isEqualTo(50L);
    }

    @Test
    void permissionCatalogEvictionRefreshesPreviouslyMissingCode() {
        Permission permission = permission(50L, "new.permission");
        when(permissionMapper.findResolvableDefinitions(100L))
                .thenReturn(List.of())
                .thenReturn(List.of(permission));

        assertThat(cache.resolvePermissionId(100L, "new.permission")).isNull();
        cache.evictPermissionCatalog(100L);
        assertThat(cache.resolvePermissionId(100L, "new.permission")).isEqualTo(50L);

        verify(permissionMapper, times(2)).findResolvableDefinitions(100L);
    }

    @Test
    void repeatedEffectiveResolutionLoadsEveryDatabaseLayerOnce() {
        stubUserRole(100L, 5L, 7L);
        stubBaseline(100L, 99L);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L));
        when(rolePermissionMapper.findPermissionIdsByRole(99L)).thenReturn(Set.of(60L));

        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L))
                .containsExactlyInAnyOrder(50L, 60L);
        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L))
                .containsExactlyInAnyOrder(50L, 60L);

        verify(userRoleMapper, times(1)).findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(roleMapper, times(1)).findByTenantIdAndCode(100L, "tenant_member");
        verify(rolePermissionMapper, times(1)).findPermissionIdsByRole(7L);
        verify(rolePermissionMapper, times(1)).findPermissionIdsByRole(99L);
    }

    @Test
    void emptyRoleAndPermissionResultsAreCachedFailClosed() {
        when(userRoleMapper.findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class))).thenReturn(List.of());
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);

        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).isEmpty();
        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).isEmpty();

        verify(userRoleMapper, times(1)).findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(roleMapper, times(1)).findByTenantIdAndCode(100L, "tenant_member");
    }

    @Test
    void tenantAndUserKeysPreventCrossTenantSnapshotReuse() {
        stubUserRole(100L, 5L, 7L);
        stubUserRole(200L, 6L, 8L);
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);
        when(roleMapper.findByTenantIdAndCode(200L, "tenant_member")).thenReturn(null);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L));
        when(rolePermissionMapper.findPermissionIdsByRole(8L)).thenReturn(Set.of(60L));

        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).containsExactly(50L);
        assertThat(cache.getEffectivePermissionIds(200L, 1L, 6L)).containsExactly(60L);

        verify(userRoleMapper).findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(userRoleMapper).findEffectiveByMemberIdAndTenantId(eq(6L), eq(200L), any(LocalDate.class));
    }

    @Test
    void usersSharingRoleReuseRoleGrantSnapshot() {
        stubUserRole(100L, 5L, 7L);
        stubUserRole(100L, 6L, 7L);
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L));

        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).containsExactly(50L);
        assertThat(cache.getEffectivePermissionIds(100L, 2L, 6L)).containsExactly(50L);

        verify(rolePermissionMapper, times(1)).findPermissionIdsByRole(7L);
        verify(roleMapper, times(1)).findByTenantIdAndCode(100L, "tenant_member");
    }

    @Test
    void userEvictionReloadsMembershipButReusesUnchangedRoleGrant() {
        stubUserRole(100L, 5L, 7L);
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L));

        cache.getEffectivePermissionIds(100L, 1L, 5L);
        cache.evictUser(100L, 1L);
        cache.getEffectivePermissionIds(100L, 1L, 5L);

        verify(userRoleMapper, times(2)).findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(rolePermissionMapper, times(1)).findPermissionIdsByRole(7L);
    }

    @Test
    void roleEvictionReloadsGrantAndDerivedEffectiveSnapshot() {
        stubUserRole(100L, 5L, 7L);
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);
        when(rolePermissionMapper.findPermissionIdsByRole(7L))
                .thenReturn(Set.of(50L))
                .thenReturn(Set.of(51L));

        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).containsExactly(50L);
        cache.evictRole(100L, 7L);
        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).containsExactly(51L);

        verify(userRoleMapper, times(1)).findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(rolePermissionMapper, times(2)).findPermissionIdsByRole(7L);
    }

    @Test
    void roleEvictionRefreshesPreviouslyMissingBaselineRole() {
        when(userRoleMapper.findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class))).thenReturn(List.of());
        Role baseline = new Role();
        baseline.setId(99L);
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member"))
                .thenReturn(null)
                .thenReturn(baseline);
        when(rolePermissionMapper.findPermissionIdsByRole(99L)).thenReturn(Set.of(60L));

        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).isEmpty();
        cache.evictRole(100L, 99L);
        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L)).containsExactly(60L);

        verify(roleMapper, times(2)).findByTenantIdAndCode(100L, "tenant_member");
    }

    @Test
    void concurrentMissesCollapseIntoSingleDatabaseLoad() throws Exception {
        CountDownLatch loaderEntered = new CountDownLatch(1);
        CountDownLatch releaseLoader = new CountDownLatch(1);
        UserRole userRole = new UserRole();
        userRole.setRoleId(7L);
        when(userRoleMapper.findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class))).thenAnswer(invocation -> {
            loaderEntered.countDown();
            releaseLoader.await(5, TimeUnit.SECONDS);
            return List.of(userRole);
        });
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L));

        ExecutorService executor = Executors.newFixedThreadPool(8);
        try {
            List<Future<Set<Long>>> futures = new java.util.ArrayList<>();
            for (int i = 0; i < 8; i++) {
                futures.add(executor.submit(() ->
                        cache.getEffectivePermissionIds(100L, 1L, 5L)));
            }
            assertThat(loaderEntered.await(5, TimeUnit.SECONDS)).isTrue();
            releaseLoader.countDown();
            for (Future<Set<Long>> future : futures) {
                assertThat(future.get(5, TimeUnit.SECONDS)).containsExactly(50L);
            }
        } finally {
            releaseLoader.countDown();
            executor.shutdownNow();
        }

        verify(userRoleMapper, times(1)).findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(rolePermissionMapper, times(1)).findPermissionIdsByRole(7L);
    }

    @Test
    void returnedSnapshotsAreImmutable() {
        stubUserRole(100L, 5L, 7L);
        when(roleMapper.findByTenantIdAndCode(100L, "tenant_member")).thenReturn(null);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L));

        Set<Long> result = cache.getEffectivePermissionIds(100L, 1L, 5L);

        assertThatThrownBy(() -> result.add(99L))
                .isInstanceOf(UnsupportedOperationException.class);
    }

    @Test
    void freshReadsBypassAllSnapshotLayersWithoutPublishingTheirValues() {
        stubUserRole(100L,5L,7L);stubBaseline(100L,8L);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L),Set.of(51L));
        when(rolePermissionMapper.findPermissionIdsByRole(8L)).thenReturn(Set.of(60L),Set.of(61L));
        assertThat(cache.getEffectivePermissionIds(100L,1L,5L)).containsExactlyInAnyOrder(50L,60L);
        assertThat(cache.withFreshReads(()->cache.getEffectivePermissionIds(100L,1L,5L))).containsExactlyInAnyOrder(51L,61L);
        assertThat(cache.getEffectivePermissionIds(100L,1L,5L)).containsExactlyInAnyOrder(50L,60L);
        verify(roleMapper,times(2)).findByTenantIdAndCode(100L,"tenant_member");
        verify(userRoleMapper,times(2)).findEffectiveByMemberIdAndTenantId(eq(5L),eq(100L),any(LocalDate.class));
        verify(rolePermissionMapper,times(2)).findPermissionIdsByRole(7L);
    }

    @Test
    void nestedFreshScopesAndExceptionalExitRestoreTheOriginalCacheMode() {
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission(50L,"code")));
        when(permissionMapper.findByTenantIdAndCode(100L,"code")).thenReturn(permission(60L,"code"));
        assertThat(cache.resolvePermissionId(100L,"code")).isEqualTo(50L);
        cache.withFreshReads(()->{
            assertThatThrownBy(()->cache.withFreshReads(()->{assertThat(cache.resolvePermissionId(100L,"code")).isEqualTo(60L);throw new IllegalStateException("fixture");}))
                    .isInstanceOf(IllegalStateException.class);
            assertThat(cache.resolvePermissionId(100L,"code")).isEqualTo(60L);
            return null;
        });
        assertThat(cache.resolvePermissionId(100L,"code")).isEqualTo(50L);
        verify(permissionMapper,times(1)).findResolvableDefinitions(100L);
        verify(permissionMapper,times(2)).findByTenantIdAndCode(100L,"code");
    }

    @Test
    void freshScopeIsNotInheritedByWorkersOrOtherTenantCachedReaders() throws Exception {
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission(50L,"code")));
        when(permissionMapper.findByTenantIdAndCode(100L,"code")).thenReturn(permission(60L,"code"));
        when(permissionMapper.findResolvableDefinitions(200L)).thenReturn(List.of(permission(70L,"other")));
        assertThat(cache.resolvePermissionId(100L,"code")).isEqualTo(50L);
        assertThat(cache.resolvePermissionId(200L,"other")).isEqualTo(70L);
        ExecutorService worker=Executors.newSingleThreadExecutor();
        try {
            cache.withFreshReads(()->{
                assertThat(cache.resolvePermissionId(100L,"code")).isEqualTo(60L);
                try {
                    assertThat(worker.submit(()->cache.resolvePermissionId(100L,"code")).get(5,TimeUnit.SECONDS)).isEqualTo(50L);
                    assertThat(worker.submit(()->cache.resolvePermissionId(200L,"other")).get(5,TimeUnit.SECONDS)).isEqualTo(70L);
                } catch(Exception failure){throw new IllegalStateException(failure);}
                return null;
            });
        } finally {worker.shutdownNow();}
        verify(permissionMapper,times(1)).findResolvableDefinitions(200L);
    }

    @Test
    void freshCallbackReadsOnlyRequestedDefinitionsIncludingNegativeLookups() {
        when(permissionMapper.findByTenantIdAndCode(100L, "read"))
                .thenReturn(permission(50L, "read"), permission(60L, "read"));
        when(permissionMapper.findByTenantIdAndCode(200L, "read"))
                .thenReturn(permission(70L, "read"));
        when(permissionMapper.findByTenantIdAndCode(100L, "missing")).thenReturn(null);

        cache.withFreshReads(() -> {
            assertThat(cache.resolvePermissionId(100L, "read")).isEqualTo(50L);
            assertThat(cache.resolvePermissionId(100L, "missing")).isNull();
            assertThat(cache.resolvePermissionId(100L, "missing")).isNull();
            assertThat(cache.resolvePermissionId(100L, "READ")).isEqualTo(50L);
            assertThat(cache.resolvePermissionId(200L, "read")).isEqualTo(70L);
            return null;
        });
        assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read")))
                .isEqualTo(60L);
        verify(permissionMapper, times(2)).findByTenantIdAndCode(100L, "read");
        verify(permissionMapper, times(1)).findByTenantIdAndCode(100L, "missing");
        verify(permissionMapper, times(1)).findByTenantIdAndCode(200L, "read");
        verify(permissionMapper, never()).findResolvableDefinitions(any());
    }

    /** Binds what Spring binds for a transaction with the given read-only flag and isolation level. */
    private static void beginTransaction(boolean readOnly, int isolation) {
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(readOnly);
        TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(isolation);
        TransactionSynchronizationManager.initSynchronization();
    }

    @Test
    void readAliasesLoadOncePerTenantIncludingAbsentCodes() {
        var codes = List.of("invoice:read", "invoice.read", "model.invoice.read");
        var batch = new java.util.ArrayList<>(codes);
        batch.add("*");
        when(permissionMapper.findLatestByCodes(100L, batch))
                .thenReturn(List.of(permission(51L, "model.Invoice.read")));
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            for (long tenant : List.of(100L, 200L, 100L)) {
                cache.withFreshReads(() -> {
                    assertThat(cache.resourcePermissionCodes(tenant, "invoice", "read")).isEqualTo(codes);
                    assertThat(cache.resolvePermissionId(tenant, "*")).isNull();
                    assertThat(cache.resolvePermissionId(tenant, "invoice:read")).isNull();
                    assertThat(cache.resolvePermissionId(tenant, "invoice.read")).isNull();
                    assertThat(cache.resolvePermissionId(tenant, "model.invoice.read"))
                            .isEqualTo(tenant == 100L ? Long.valueOf(51) : null);
                    return null;
                });
            }
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper).findLatestByCodes(100L, batch);
        verify(permissionMapper).findLatestByCodes(200L, batch);
        verify(permissionMapper, never()).findByTenantIdAndCode(any(), any());
    }

    @Test
    void ordinaryAliasesAndGrantsAreFreshAfterRevocationAndIsolatedByTenantAndRole() {
        var codes = List.of("invoice:update", "invoice.update", "model.invoice.update");
        when(permissionMapper.findLatestByCodes(100L, codes))
                .thenReturn(List.of(permission(50L, codes.get(2))));
        when(permissionMapper.findLatestByCodes(200L, codes))
                .thenReturn(List.of(permission(60L, codes.get(2))));
        stubUserRole(100L, 5L, 7L);
        stubUserRole(100L, 6L, 8L);
        stubUserRole(200L, 5L, 9L);
        when(rolePermissionMapper.findPermissionIdsByRole(7L)).thenReturn(Set.of(50L), Set.of());
        when(rolePermissionMapper.findPermissionIdsByRole(8L)).thenReturn(Set.of());
        when(rolePermissionMapper.findPermissionIdsByRole(9L)).thenReturn(Set.of(60L));
        beginTransaction(false, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            java.util.function.BiFunction<Long, Long, Boolean> granted = (tenant, member) ->
                    cache.withFreshReads(() -> {
                        cache.primeOrdinaryAliases(tenant, "invoice", "update", codes);
                        assertThat(cache.resolvePermissionId(tenant, codes.get(0))).isNull();
                        assertThat(cache.resolvePermissionId(tenant, codes.get(1))).isNull();
                        var id = cache.resolvePermissionId(tenant, codes.get(2));
                        assertThat(id).isEqualTo(tenant == 100L ? 50L : 60L);
                        return cache.getEffectivePermissionIds(tenant, 1L, member).contains(id);
                    });
            assertThat(granted.apply(100L, 5L)).isTrue();
            assertThat(granted.apply(100L, 6L)).isFalse();
            assertThat(granted.apply(200L, 5L)).isTrue();
            assertThat(granted.apply(100L, 5L)).isFalse();
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper, times(3)).findLatestByCodes(100L, codes);
        verify(permissionMapper, never()).findByTenantIdAndCode(any(), any());
        verify(permissionMapper, never()).findResolvableDomainDefinitions(any());
    }

    @Test
    void primingDoesNotReplaceTheDomainCatalogOrEscapeTheDecision() {
        var codes = List.of("invoice:read", "invoice.read", "model.invoice.read");
        var domain = permission(70L, "sales.read");
        domain.setResourceType("operation");
        domain.setResourceCode("sales");
        domain.setAction("read");
        domain.setExtension(Map.of("domainModels", Map.of("invoice", List.of("read"))));
        when(permissionMapper.findLatestByCodes(100L, codes)).thenReturn(List.of(permission(55L, codes.get(2))));
        when(permissionMapper.findResolvableDomainDefinitions(100L)).thenReturn(List.of(domain));
        when(permissionMapper.findByTenantIdAndCode(100L, codes.get(2))).thenReturn(null);
        cache.withFreshReads(() -> {
            cache.primeOrdinaryAliases(100L, "invoice", "read", codes);
            assertThat(cache.resolvePermissionId(100L, codes.get(2))).isEqualTo(55L);
            verify(permissionMapper, never()).findResolvableDomainDefinitions(any());
            assertThat(cache.hasDomainModel(100L, "invoice")).isTrue();
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, codes.get(2)))).isNull();
            assertThat(cache.resolvePermissionId(100L, codes.get(2))).isEqualTo(55L);
            return null;
        });
        // Only the ownership check needs the domain catalog. The nested lookup reads the code directly.
        verify(permissionMapper).findResolvableDomainDefinitions(100L);
        verify(permissionMapper).findByTenantIdAndCode(100L, codes.get(2));
    }

    @Test
    void separateFreshCallbacksEachReadAgainOutsideATransaction() {
        when(permissionMapper.findByTenantIdAndCode(100L, "read")).thenReturn(permission(50L, "read"));
        cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"));
        cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"));
        verify(permissionMapper, times(2)).findByTenantIdAndCode(100L, "read");
    }

    @Test
    void separateFreshCallbacksReadAgainInsideAWritableTransaction() {
        when(permissionMapper.findByTenantIdAndCode(100L, "read")).thenReturn(permission(50L, "read"));
        beginTransaction(false, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"));
            cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"));
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper, times(2)).findByTenantIdAndCode(100L, "read");
    }

    @Test
    void separateFreshCallbacksShareOneReadInsideOneReadOnlySnapshotTransaction() {
        // A read-only REST route runs many record authorizations in one such transaction; each of them
        // opens its own fresh callback and used to load the same definitions again.
        when(permissionMapper.findByTenantIdAndCode(100L, "read")).thenReturn(permission(50L, "read"));
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"))).isEqualTo(50L);
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"))).isEqualTo(50L);
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper, times(1)).findByTenantIdAndCode(100L, "read");
    }

    @Test
    void aDefinitionThatDoesNotExistIsNotLookedUpAgainInTheSameReadOnlySnapshotTransaction() {
        when(permissionMapper.findByTenantIdAndCode(100L, "missing")).thenReturn(null);
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "missing"))).isNull();
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "missing"))).isNull();
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper, times(1)).findByTenantIdAndCode(100L, "missing");
    }

    @Test
    void theNextReadOnlySnapshotTransactionReadsAgain() {
        when(permissionMapper.findByTenantIdAndCode(100L, "read"))
                .thenReturn(permission(50L, "read"), permission(60L, "read"));
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"))).isEqualTo(50L);
        } finally {
            TransactionSynchronizationManager.clear();
        }
        beginTransaction(true, TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try {
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionId(100L, "read"))).isEqualTo(60L);
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper, times(2)).findByTenantIdAndCode(100L, "read");
    }

    @Test
    void nestedFreshCallbackReadsAgainAndRestoresTheOuterSnapshotAfterFailure() {
        when(permissionMapper.findByTenantIdAndCode(100L, "read"))
                .thenReturn(permission(50L, "read"), permission(60L, "read"));
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(permission(70L, "read")));
        cache.withFreshReads(() -> {
            assertThat(cache.resolvePermissionId(100L, "read")).isEqualTo(50L);
            assertThatThrownBy(() -> cache.withFreshReads(() -> {
                assertThat(cache.resolvePermissionId(100L, "read")).isEqualTo(60L);
                throw new IllegalStateException("fixture");
            })).isInstanceOf(IllegalStateException.class);
            assertThat(cache.resolvePermissionId(100L, "read")).isEqualTo(50L);
            return null;
        });
        assertThat(cache.resolvePermissionId(100L, "read")).isEqualTo(70L);
        verify(permissionMapper, times(1)).findResolvableDefinitions(100L);
        verify(permissionMapper, times(2)).findByTenantIdAndCode(100L, "read");
    }

    @Test
    void freshCallbackReusesAllEffectiveSnapshotLayersWithoutPublishingThem() {
        stubUserRole(100L, 5L, 7L);
        stubBaseline(100L, 8L);
        when(rolePermissionMapper.findPermissionIdsByRole(7L))
                .thenReturn(Set.of(50L), Set.of(51L));
        when(rolePermissionMapper.findPermissionIdsByRole(8L))
                .thenReturn(Set.of(60L), Set.of(61L));
        cache.withFreshReads(() -> {
            assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L))
                    .containsExactlyInAnyOrder(50L, 60L);
            assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L))
                    .containsExactlyInAnyOrder(50L, 60L);
            return null;
        });
        assertThat(cache.getEffectivePermissionIds(100L, 1L, 5L))
                .containsExactlyInAnyOrder(51L, 61L);
        verify(roleMapper, times(2)).findByTenantIdAndCode(100L, "tenant_member");
        verify(userRoleMapper, times(2))
                .findEffectiveByMemberIdAndTenantId(eq(5L), eq(100L), any(LocalDate.class));
        verify(rolePermissionMapper, times(2)).findPermissionIdsByRole(7L);
        verify(rolePermissionMapper, times(2)).findPermissionIdsByRole(8L);
    }

    @Test
    void singleWritableDecisionReadsOnlyTheRequestedCodeAndReloadsAfterReplacement() {
        var domain = permission(901L, "example.cap.write");
        domain.setResourceType("operation");
        domain.setResourceCode("example");
        domain.setAction("write");
        domain.setExtension(Map.of("domainModels", Map.of("example_record", List.of("update"))));
        var replacement = permission(902L, "example.cap.write");
        when(permissionMapper.findByTenantIdAndCode(100L, "example.cap.write")).thenReturn(domain, replacement);
        beginTransaction(false, TransactionDefinition.ISOLATION_SERIALIZABLE);
        try {
            cache.withFreshReads(() -> {
                assertThat(cache.resolvePermissionDefinition(100L, "EXAMPLE.CAP.WRITE")).isSameAs(domain);
                assertThat(cache.resolvePermissionId(100L, "example.cap.write")).isEqualTo(901L);
                return null;
            });
            assertThat(cache.withFreshReads(() -> cache.resolvePermissionDefinition(100L, "example.cap.write")))
                    .isSameAs(replacement);
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(permissionMapper, times(2)).findByTenantIdAndCode(100L, "example.cap.write");
        verify(permissionMapper, never()).findResolvableDomainDefinitions(any());
        verify(permissionMapper, never()).findResolvableDefinitions(any());
    }

    @Test
    void standaloneMalformedEffectsCannotDisappearFromOwnershipChecks() {
        var invalid = permission(901L, "example.cap.write");
        invalid.setExtension(Map.of("commandEffects", Map.of("derived", List.of("update"))));
        when(permissionMapper.findResolvableDefinitions(100L)).thenReturn(List.of(invalid));
        assertThatThrownBy(() -> cache.resourcePermissionCodes(100L, "unrelated", "read"))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
    }

    @Test
    void freshDomainOwnershipUsesOnlyDomainDefinitionsAndReloadsNextCallback() {
        Permission read = permission(901L, "example.cap.read");
        read.setResourceType("operation"); read.setResourceCode("example"); read.setAction("read");
        read.setExtension(Map.of("domainModels", Map.of("example_record", List.of("read"))));
        when(permissionMapper.findResolvableDomainDefinitions(100L)).thenReturn(List.of(read), List.of());
        cache.withFreshReads(() -> {
            assertThat(cache.hasDomainModel(100L, "example_record")).isTrue();
            assertThat(cache.resourcePermissionCodes(100L, "example_record", "read")).containsExactly("example.cap.read");
            assertThat(cache.domainPermissionAlternatives(100L, "example.cap.read")).containsExactly("example.cap.read");
            return null;
        });
        assertThat(cache.withFreshReads(() -> cache.hasDomainModel(100L, "example_record"))).isFalse();
        verify(permissionMapper, times(2)).findResolvableDomainDefinitions(100L);
        verify(permissionMapper, never()).findResolvableDefinitions(any());
        verify(permissionMapper, never()).findByTenantIdAndCode(100L, "example.cap.read");
    }

    @Test
    void freshDomainOwnershipStillRejectsMalformedPublishedPolicies() {
        Permission invalid = permission(901L, "example.cap.read");
        invalid.setExtension(Map.of("domainModels", "invalid"));
        when(permissionMapper.findResolvableDomainDefinitions(100L)).thenReturn(List.of(invalid));
        assertThatThrownBy(() -> cache.withFreshReads(() -> cache.hasDomainModel(100L, "example_record")))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
    }

    private void stubUserRole(Long tenantId, Long memberId, Long roleId) {
        UserRole userRole = new UserRole();
        userRole.setRoleId(roleId);
        when(userRoleMapper.findEffectiveByMemberIdAndTenantId(eq(memberId), eq(tenantId), any(LocalDate.class)))
                .thenReturn(List.of(userRole));
    }

    private void stubBaseline(Long tenantId, Long roleId) {
        Role baseline = new Role();
        baseline.setId(roleId);
        when(roleMapper.findByTenantIdAndCode(tenantId, "tenant_member"))
                .thenReturn(baseline);
    }

    private Permission permission(Long id, String code) {
        Permission permission = new Permission();
        permission.setId(id);
        permission.setCode(code);
        return permission;
    }
}

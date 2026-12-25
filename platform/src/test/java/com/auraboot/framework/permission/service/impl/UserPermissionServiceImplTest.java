package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Unit tests for the permission service boundary and fail-closed context guards. */
@ExtendWith(MockitoExtension.class)
class UserPermissionServiceImplTest {

    @Test void ownedModelDoesNotUseRetainedChildFunctionGrants() {
        when(permissionSnapshotCache.hasDomainModel(100L, "owned")).thenReturn(true);
        when(permissionSnapshotCache.resourcePermissionCodes(100L, "owned", "update")).thenReturn(List.of("example.cap.write"));
        when(permissionSnapshotCache.resolvePermissionId(100L, "example.cap.write")).thenReturn(900L);
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L)).thenReturn(Set.of(42L));
        when(permissionSnapshotCache.resolvePermissionId(100L, "*")).thenReturn(7L);
        assertThat(service.hasPermission(1L, "model.owned.update")).isFalse();
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L)).thenReturn(Set.of(900L));
        assertThat(service.hasPermission(1L, "model.owned.update")).isTrue();
        verify(permissionSnapshotCache, never()).resolvePermissionId(100L, "model.owned.update");
    }

    @Test
    void currentEffectiveRolesUseNativeDatedBindingsAndRejectForeignDisabledDeletedRoles() {
        when(permissionSnapshotCache.getUserRoleIds(100L,1L,5L)).thenReturn(List.of(1L,2L,3L,4L));
        var baseline=role(5L,100L,"tenant_member","active",false);
        when(roleMapper.findByTenantIdAndCode(100L,"tenant_member")).thenReturn(baseline);
        when(roleMapper.selectBatchIds(Set.of(1L,2L,3L,4L,5L))).thenReturn(List.of(
                role(1L,100L,"catalog","active",false),role(2L,101L,"foreign","active",false),
                role(3L,100L,"disabled","inactive",false),role(4L,100L,"deleted","active",true),baseline));
        assertThat(service.getCurrentEffectiveRoleCodes()).containsExactlyInAnyOrder("catalog","tenant_member");
    }

    @Test
    void currentEffectiveRolesFailClosedWithoutSubjectAndCannotBeMutated() {
        when(permissionSnapshotCache.getUserRoleIds(100L,1L,5L)).thenReturn(List.of(1L));
        when(roleMapper.selectBatchIds(Set.of(1L))).thenReturn(List.of(role(1L,100L,"catalog","active",false)));
        org.assertj.core.api.Assertions.assertThatThrownBy(()->service.getCurrentEffectiveRoleCodes().clear()).isInstanceOf(UnsupportedOperationException.class);
        MetaContext.clear(); assertThat(service.getCurrentEffectiveRoleCodes()).isEmpty();
    }

    private com.auraboot.framework.rbac.entity.Role role(Long id,Long tenant,String code,String status,boolean deleted) {
        var role=new com.auraboot.framework.rbac.entity.Role();role.setId(id);role.setTenantId(tenant);role.setCode(code);role.setStatus(status);role.setDeletedFlag(deleted);return role;
    }

    @Mock
    private com.auraboot.framework.application.security.AdminRoleChecker adminRoleChecker;

    @Mock
    private PermissionSnapshotCache permissionSnapshotCache;

    @Mock
    private com.auraboot.framework.rbac.mapper.RoleMapper roleMapper;

    @Mock
    private com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog applicationRuntimeDefinitionCatalog;

    @InjectMocks
    private UserPermissionServiceImpl service;

    @BeforeEach
    void setUp() {
        MetaContext.setContext(100L, 1L, "u-pid", "tester");
        MetaContext.setMemberId(5L);
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
        TransactionSynchronizationManager.clear();
    }

    @Test
    void missingAliasesShareOneBootstrapCheckButOnlyWithinOneSnapshotDecision() {
        var domains = org.mockito.Mockito.mock(com.auraboot.framework.permission.service.DomainCommandAuthorization.class);
        when(domains.authorize(org.mockito.ArgumentMatchers.anyString())).thenReturn(null);
        var aliases = List.of("stock:read", "stock.read", "model.stock.read");
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(
                org.springframework.transaction.TransactionDefinition.ISOLATION_SERIALIZABLE);
        when(permissionSnapshotCache.resolvePermissionId(org.mockito.ArgumentMatchers.eq(100L), org.mockito.ArgumentMatchers.anyString())).thenReturn(null);
        when(adminRoleChecker.hasRole(100L, 1L, "tenant_admin")).thenReturn(false, true, false);
        assertThat(service.firstGrantedAlias(1L, aliases, domains)).isNull();
        assertThat(service.firstGrantedAlias(1L, aliases, domains)).isEqualTo("stock:read");
        assertThat(service.firstGrantedAlias(1L, aliases, domains)).isNull();
        verify(adminRoleChecker, times(3)).hasRole(100L, 1L, "tenant_admin");
    }

    @Test
    void missingAliasesOutsideASnapshotStillCheckEachPermission() {
        var domains = org.mockito.Mockito.mock(com.auraboot.framework.permission.service.DomainCommandAuthorization.class);
        when(domains.authorize(org.mockito.ArgumentMatchers.anyString())).thenReturn(null);
        when(permissionSnapshotCache.resolvePermissionId(org.mockito.ArgumentMatchers.eq(100L), org.mockito.ArgumentMatchers.anyString())).thenReturn(null);
        when(adminRoleChecker.hasRole(100L, 1L, "tenant_admin")).thenReturn(false, true);
        assertThat(service.firstGrantedAlias(1L, List.of("stock:read", "stock.read"), domains)).isEqualTo("stock.read");
    }

    @Test
    void domainDenialAndRegisteredGrantRemainIndependentOfBootstrap() {
        var domains = org.mockito.Mockito.mock(com.auraboot.framework.permission.service.DomainCommandAuthorization.class);
        when(domains.authorize(org.mockito.ArgumentMatchers.anyString())).thenReturn(null);
        when(domains.authorize("stock:read")).thenReturn(false);
        when(permissionSnapshotCache.resolvePermissionId(100L, "model.stock.read")).thenReturn(501L);
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L)).thenReturn(Set.of(501L));
        assertThat(service.firstGrantedAlias(1L, List.of("stock:read", "model.stock.read"), domains))
                .isEqualTo("model.stock.read");
        verify(adminRoleChecker, never()).hasRole(100L, 1L, "tenant_admin");
    }

    @Test
    void snapshotAliasCheckCannotFollowAnotherTenantOrMember() {
        var domains = org.mockito.Mockito.mock(com.auraboot.framework.permission.service.DomainCommandAuthorization.class);
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(
                org.springframework.transaction.TransactionDefinition.ISOLATION_REPEATABLE_READ);
        when(domains.authorize("stock:read")).thenAnswer(ignored -> {
            MetaContext.setContext(200L, 1L, "u-pid", "tester");
            MetaContext.setMemberId(6L);
            return true;
        });
        assertThat(service.firstGrantedAlias(1L, List.of("stock:read"), domains)).isNull();
        verify(adminRoleChecker, never()).hasRole(100L, 1L, "tenant_admin");
    }

    @Test
    void permissionResolutionFailsClosedWithoutTenantContext() {
        MetaContext.clear();

        assertThat(service.getUserPermissionIds(1L)).isEmpty();
        assertThat(service.hasPermission(1L, "model.user.read")).isFalse();
        verify(permissionSnapshotCache, never()).getEffectivePermissionIds(100L, 1L, 5L);
    }

    @Test
    void permissionResolutionFailsClosedWithoutMemberContext() {
        MetaContext.setMemberId(null);

        assertThat(service.getUserPermissionIds(1L)).isEmpty();
        verify(permissionSnapshotCache, never()).getEffectivePermissionIds(100L, 1L, 5L);
    }

    @Test
    void getUserPermissionIdsDelegatesToAtomicSnapshotCache() {
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L))
                .thenReturn(Set.of(50L, 51L));

        assertThat(service.getUserPermissionIds(1L)).containsExactlyInAnyOrder(50L, 51L);
        verify(permissionSnapshotCache).getEffectivePermissionIds(100L, 1L, 5L);
    }

    @Test
    void permissionCodeResolutionUsesTenantCatalogAndEffectiveSnapshot() {
        when(permissionSnapshotCache.resolvePermissionId(100L, "model.user.read"))
                .thenReturn(50L);
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L))
                .thenReturn(Set.of(50L));

        assertThat(service.hasPermission(1L, "model.user.read")).isTrue();
    }

    @Test
    void wildcardBootstrapGrantAuthorizesCodesRegisteredAfterBootstrap() {
        // tenant_admin holds the materialized "*" wildcard, not the post-bootstrap code.
        when(permissionSnapshotCache.resolvePermissionId(100L, "model.page_schema.read"))
                .thenReturn(51L);
        when(permissionSnapshotCache.resolvePermissionId(100L, "*"))
                .thenReturn(7L);
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L))
                .thenReturn(Set.of(7L));

        assertThat(service.hasPermission(1L, "model.page_schema.read")).isTrue();
    }

    @Test
    void withoutAWildcardGrantThePostBootstrapCodeStaysDenied() {
        when(permissionSnapshotCache.resolvePermissionId(100L, "model.page_schema.read"))
                .thenReturn(51L);
        when(permissionSnapshotCache.resolvePermissionId(100L, "*"))
                .thenReturn(7L);
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L))
                .thenReturn(Set.of(50L));

        assertThat(service.hasPermission(1L, "model.page_schema.read")).isFalse();
    }

    @Test
    void tenantAdminIncludesEveryPermissionDeclaredByTheBoundRelease() {
        com.auraboot.framework.rbac.entity.Role role = new com.auraboot.framework.rbac.entity.Role();
        role.setCode("tenant_admin");
        when(roleMapper.findByMemberIdAndTenantId(5L, 100L)).thenReturn(List.of(role));
        when(applicationRuntimeDefinitionCatalog.permissionCodes(100L, "aura-edu"))
                .thenReturn(Set.of("model.xy_reward_sku.read"));
        ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);

        assertThat(service.hasPermission(1L, "model.xy_reward_sku.read")).isTrue();
    }

    @Test
    void explicitMemberPermissionCheckDoesNotReuseCurrentActorMember() {
        when(permissionSnapshotCache.resolvePermissionId(200L, "admin.customer.impersonate"))
                .thenReturn(70L);
        when(permissionSnapshotCache.getEffectivePermissionIds(200L, 2L, 9L))
                .thenReturn(Set.of());

        assertThat(service.hasPermission(200L, 2L, 9L, "admin.customer.impersonate"))
                .isFalse();
        verify(permissionSnapshotCache).getEffectivePermissionIds(200L, 2L, 9L);
        verify(permissionSnapshotCache, never()).getEffectivePermissionIds(200L, 2L, 5L);
    }

    @Test
    void explicitReleasePermissionsUseTheTargetMemberAndTenant() {
        com.auraboot.framework.rbac.entity.Role role = new com.auraboot.framework.rbac.entity.Role();
        role.setCode("xy_teacher");
        when(roleMapper.findByMemberIdAndTenantId(9L, 200L)).thenReturn(List.of(role));
        when(applicationRuntimeDefinitionCatalog.permissionsForRoles(
                200L, "aura-edu", Set.of("xy_teacher"))).thenReturn(Set.of("xy.score.submit"));
        ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);

        assertThat(service.hasPermission(200L, 2L, 9L, "xy.score.submit")).isTrue();
        verify(roleMapper, never()).findByMemberIdAndTenantId(5L, 100L);
        verify(permissionSnapshotCache, never()).getEffectivePermissionIds(100L, 1L, 5L);
    }

    /** Binds what Spring binds for a read-only repeatable-read transaction (what a read-only REST route runs in). */
    private static void beginReadOnlySnapshotTransaction() {
        TransactionSynchronizationManager.setActualTransactionActive(true);
        TransactionSynchronizationManager.setCurrentTransactionReadOnly(true);
        TransactionSynchronizationManager.setCurrentTransactionIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        TransactionSynchronizationManager.initSynchronization();
    }

    private void releaseReadsAreEnabled() {
        com.auraboot.framework.rbac.entity.Role role = new com.auraboot.framework.rbac.entity.Role();
        role.setCode("xy_teacher");
        when(roleMapper.findByMemberIdAndTenantId(9L, 200L)).thenReturn(List.of(role));
        when(applicationRuntimeDefinitionCatalog.permissionsForRoles(
                200L, "aura-edu", Set.of("xy_teacher"))).thenReturn(Set.of("xy.score.submit"));
        ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);
    }

    @Test
    void roleCodesAreReadOnEveryCheckOutsideASnapshotTransaction() {
        releaseReadsAreEnabled();

        assertThat(service.hasPermission(200L, 2L, 9L, "xy.score.submit")).isTrue();
        assertThat(service.hasPermission(200L, 2L, 9L, "xy.score.submit")).isTrue();
        verify(roleMapper, times(2)).findByMemberIdAndTenantId(9L, 200L);
    }

    @Test
    void roleCodesAreReadOnceInsideOneReadOnlySnapshotTransaction() {
        releaseReadsAreEnabled();
        beginReadOnlySnapshotTransaction();
        try {
            assertThat(service.hasPermission(200L, 2L, 9L, "xy.score.submit")).isTrue();
            assertThat(service.hasPermission(200L, 2L, 9L, "xy.score.submit")).isTrue();
        } finally {
            TransactionSynchronizationManager.clear();
        }
        verify(roleMapper, times(1)).findByMemberIdAndTenantId(9L, 200L);
    }

    @Test
    void unknownPermissionCodeFailsClosedWithoutLoadingUserSnapshot() {
        when(permissionSnapshotCache.resolvePermissionId(100L, "missing.code")).thenReturn(null);

        assertThat(service.hasPermission(1L, "missing.code")).isFalse();
        verify(permissionSnapshotCache, never()).getEffectivePermissionIds(100L, 1L, 5L);
    }

    @Test
    void unknownPermissionAllowsTenantAdminBootstrapWithoutLoadingSnapshot() {
        when(permissionSnapshotCache.resolvePermissionId(100L, "bootstrap.code")).thenReturn(null);
        when(adminRoleChecker.hasRole(100L, 1L,
                com.auraboot.framework.permission.enums.RoleCodes.TENANT_ADMIN)).thenReturn(true);

        assertThat(service.hasPermission(1L, "bootstrap.code")).isTrue();
        verify(permissionSnapshotCache, never()).getEffectivePermissionIds(100L, 1L, 5L);
    }

    @Test
    void registeredPermissionRequiresAnEffectiveGrant() {
        when(permissionSnapshotCache.resolvePermissionId(100L, "registered.code")).thenReturn(50L);
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L)).thenReturn(Set.of());

        assertThat(service.hasPermission(1L, "registered.code")).isFalse();
        verify(adminRoleChecker, never()).hasRole(100L, 1L,
                com.auraboot.framework.permission.enums.RoleCodes.TENANT_ADMIN);
    }

    @Test
    void permissionChecksHandleInvalidInputs() {
        assertThat(service.hasPermission(null, "code")).isFalse();
        assertThat(service.hasPermission(1L, (String) null)).isFalse();
        assertThat(service.hasPermission(1L, "")).isFalse();
        assertThat(service.hasPermission(null, 50L)).isFalse();
        assertThat(service.hasPermission(1L, (Long) null)).isFalse();
    }

    @Test
    void allAndAnyChecksReuseResolvedSnapshot() {
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L))
                .thenReturn(Set.of(50L, 51L));

        assertThat(service.hasAllPermissions(1L, List.of(50L, 51L))).isTrue();
        assertThat(service.hasAnyPermission(1L, List.of(99L, 50L))).isTrue();
        assertThat(service.hasAnyPermission(1L, List.of(98L, 99L))).isFalse();
    }

    @Test
    void allAndAnyChecksRejectEmptyInput() {
        assertThat(service.hasAllPermissions(null, List.of(1L))).isFalse();
        assertThat(service.hasAllPermissions(1L, null)).isFalse();
        assertThat(service.hasAllPermissions(1L, List.of())).isFalse();
        assertThat(service.hasAnyPermission(null, List.of(1L))).isFalse();
        assertThat(service.hasAnyPermission(1L, null)).isFalse();
        assertThat(service.hasAnyPermission(1L, List.of())).isFalse();
    }

    @Test
    void batchResolutionReturnsOneEntryPerRequestedUser() {
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 1L, 5L))
                .thenReturn(Set.of(50L));
        when(permissionSnapshotCache.getEffectivePermissionIds(100L, 2L, 5L))
                .thenReturn(Set.of(60L));

        Map<Long, Set<Long>> result = service.batchGetUserPermissionIds(List.of(1L, 2L));

        assertThat(result.get(1L)).containsExactly(50L);
        assertThat(result.get(2L)).containsExactly(60L);
        assertThat(service.batchGetUserPermissionIds(List.of())).isEmpty();
    }

    @Test
    void evictionsCarryExplicitTenantKeys() {
        service.evictUserPermissions(100L, 1L);
        service.evictRoleUsers(100L, 7L);
        service.evictPermissionDefinitions(100L);

        verify(permissionSnapshotCache).evictUser(100L, 1L);
        verify(permissionSnapshotCache).evictRole(100L, 7L);
        verify(permissionSnapshotCache).evictPermissionCatalog(100L);
    }

    @Test
    void legacyContextEvictionsAndCatalogClearRemainSupported() {
        service.evictUserPermissions(1L);
        service.evictRoleUsers(7L);
        service.clearPermissionCodeCache();

        verify(permissionSnapshotCache).evictUser(100L, 1L);
        verify(permissionSnapshotCache).evictRole(100L, 7L);
        verify(permissionSnapshotCache).clearPermissionCatalogs();
    }
}

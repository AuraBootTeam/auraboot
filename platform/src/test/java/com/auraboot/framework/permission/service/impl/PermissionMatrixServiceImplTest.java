package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.permission.dto.PermissionDTO;
import com.auraboot.framework.permission.dto.PermissionGrantRequest;
import com.auraboot.framework.permission.dto.PermissionMatrixDTO;
import com.auraboot.framework.permission.entity.RoleDataScope;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.permission.service.DataScopeService;
import com.auraboot.framework.permission.service.PermissionPolicyService;
import com.auraboot.framework.permission.service.PermissionService;
import com.auraboot.framework.permission.service.RolePermissionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.postgresql.util.PGobject;

import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit tests for {@link PermissionMatrixServiceImpl}.
 */
@ExtendWith(MockitoExtension.class)
class PermissionMatrixServiceImplTest {
    @org.mockito.Mock
    private com.auraboot.framework.permission.service.RoleAuthorizationWriteLock authorizationWriteLock;


    @Mock private com.auraboot.framework.permission.service.RoleAuthorizationAuthoringAccess authoringAccess;
    @Mock private com.auraboot.framework.rbac.service.RoleService roles;
    @org.junit.jupiter.api.BeforeEach void identity() {
        com.auraboot.framework.application.tenant.MetaContext.setContext(100L,20L,"unit-user","Unit");
        com.auraboot.framework.application.tenant.MetaContext.setMemberId(30L);
        org.mockito.Mockito.lenient().when(permissionService.findRoleConfiguredPermissions(org.mockito.ArgumentMatchers.anyLong()))
                .thenAnswer(call -> {
                    java.util.Set<Long> fixtureIds = rolePermissionService.getPermissionIdsByRoleId(call.getArgument(0));
                    return permissionService.findAllActive().stream().filter(permission -> fixtureIds.contains(permission.getId())).toList();
                });
    }
    @org.junit.jupiter.api.AfterEach void clear() {com.auraboot.framework.application.tenant.MetaContext.clear();}

    @Mock
    private PermissionService permissionService;

    @Mock
    private PermissionMapper permissionMapper;

    @Mock
    private RolePermissionService rolePermissionService;

    @Mock
    private DataScopeService dataScopeService;

    @Mock
    private PermissionPolicyService policyService;

    @Spy
    private ObjectMapper objectMapper = new ObjectMapper();

    @InjectMocks
    private PermissionMatrixServiceImpl service;

    @Test void addsOnlyANewReadWithCreatorScope() {
        var read = permission(9L, "model.orders.read", null, null, "model", "orders", "read");
        when(permissionService.findAllActive()).thenReturn(List.of(read));
        service.grantSelfRead(7L, "pid-9");
        verify(authoringAccess).requireWrite();
        verify(authoringAccess).requireTarget(7L);
        verify(rolePermissionService).assignPermissionsToRole(7L, List.of(9L));
        verify(dataScopeService).setScope(100L, 7L, "orders", "read", "self", "MAX");
    }

    @Test void refusesExistingGrantsScopesAndNonReads() {
        var read = permission(9L, "model.orders.read", null, null, "model", "orders", "read");
        var edit = permission(10L, "model.orders.update", null, null, "model", "orders", "update");
        when(permissionService.findAllActive()).thenReturn(List.of(read, edit));
        assertThatThrownBy(() -> service.grantSelfRead(7L, "pid-10")).isInstanceOf(RootUnCheckedException.class);
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of(9L));
        assertThatThrownBy(() -> service.grantSelfRead(7L, "pid-9")).isInstanceOf(RootUnCheckedException.class);
        var scope = new RoleDataScope();
        scope.setResourceCode("orders");
        scope.setActionCode("read");
        when(dataScopeService.getScopesByRole(100L, 8L)).thenReturn(List.of(scope));
        assertThatThrownBy(() -> service.grantSelfRead(8L, "pid-9")).isInstanceOf(RootUnCheckedException.class);
        org.mockito.Mockito.verify(rolePermissionService, org.mockito.Mockito.never())
                .assignPermissionsToRole(org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyList());
    }

    @Test void actionScopeUsesTheSameAuthoringBoundaryAndCurrentPermissionMapping() {
        var p=permission(9L,"model.orders.read",null,null,"model","orders","read");
        when(permissionService.findAllActive()).thenReturn(List.of(p));
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of(9L));
        service.setRoleScope(100L,7L,new com.auraboot.framework.permission.dto.DataScopeUpdateRequest("orders","read","self","MAX"));
        verify(authoringAccess).requireWrite();verify(authoringAccess).requireTarget(7L);
        verify(dataScopeService).setScope(100L,7L,"orders","read","self","MAX");
    }

    @Test void defaultApplicationJoinsTheSameManagementOperationAndPreservesNullClear() {
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of());
        service.setDefaultRoleScope(100L,7L,"self");
        verify(roles).setDefaultDataScopeType(7L,"self");
        service.setDefaultRoleScope(100L,7L,null);
        verify(roles).setDefaultDataScopeType(7L,null);
    }

    @Test void foreignTenantCannotApplyDefaultEvenToAnEmptyRole() {
        assertThatThrownBy(()->service.applyDefaultScopeToCurrentGrants(101L,7L,"all"))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        org.mockito.Mockito.verifyNoInteractions(rolePermissionService,dataScopeService,permissionService);
    }

    @Test void revokedAuthorityCannotPassAnEmptyBatch() {
        org.mockito.Mockito.doThrow(new org.springframework.security.access.AccessDeniedException("Revoked"))
                .when(authoringAccess).requireWrite();
        assertThatThrownBy(()->service.batchUpdateRolePermissions(7L,List.of()))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        org.mockito.Mockito.verifyNoInteractions(rolePermissionService,dataScopeService);
    }

    @Test void ungrantedActionCannotBePreconfiguredToAll() {
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of());
        when(permissionService.findAllActive()).thenReturn(List.of());
        assertThatThrownBy(()->service.setRoleScope(100L,7L,new com.auraboot.framework.permission.dto.DataScopeUpdateRequest("orders","read","all","MAX")))
                .isInstanceOf(RootUnCheckedException.class);
        org.mockito.Mockito.verifyNoInteractions(dataScopeService);
    }

    @Test
    void findPermissionIdByPidUsesThePidQuery() {
        Permission permission = new Permission();
        permission.setId(41L);
        when(permissionMapper.findByPids(List.of("permission-pid"))).thenReturn(List.of(permission));
        assertThat(service.findPermissionIdByPid("permission-pid")).isEqualTo(41L);
        verify(permissionMapper).findByPids(List.of("permission-pid"));
    }

    @Test
    void findPermissionIdByPidRejectsAbsence() {
        when(permissionMapper.findByPids(List.of("missing"))).thenReturn(List.of());
        assertThatThrownBy(() -> service.findPermissionIdByPid("missing"))
                .isInstanceOf(RootUnCheckedException.class)
                .hasMessageContaining("Permission not found by PID: missing");
    }

    @Test
    void findPermissionIdByPidPropagatesReadFailures() {
        IllegalStateException failure = new IllegalStateException("permission read failed");
        when(permissionMapper.findByPids(List.of("permission-pid"))).thenThrow(failure);
        assertThatThrownBy(() -> service.findPermissionIdByPid("permission-pid"))
                .isSameAs(failure);
    }

    private PermissionDTO permission(Long id, String code, Integer level, Long parentId,
                                     String resourceType, String resourceCode, String action) {
        PermissionDTO p = new PermissionDTO();
        p.setId(id);
        p.setPid("pid-" + id);
        p.setCode(code);
        p.setName(code);
        p.setLevel(level);
        p.setParentId(parentId);
        p.setResourceType(resourceType);
        p.setResourceCode(resourceCode);
        p.setAction(action);
        return p;
    }

    @Test
    void getMatrixBuildsHierarchyFromLevels() {
        PermissionDTO module = permission(1L, "model", 1, null, "MODEL", null, null);
        PermissionDTO resource = permission(2L, "model.user", 2, 1L, "MODEL", "model.user", null);
        PermissionDTO action = permission(3L, "model.user.read", 3, 2L, "MODEL", "model.user", "read");
        when(permissionService.findAllActive()).thenReturn(List.of(module, resource, action));

        PermissionMatrixDTO matrix = service.getMatrix(100L);

        assertThat(matrix.modules()).hasSize(1);
        assertThat(matrix.modules().get(0).resources()).hasSize(1);
        assertThat(matrix.modules().get(0).resources().get(0).actions()).hasSize(1);
        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).action()).isEqualTo("read");
    }

    @Test
    void getMatrixPreservesFlatActionsWhenHierarchyExists() {
        PermissionDTO module = permission(1L, "model", 1, null, "MODEL", null, null);
        PermissionDTO resource = permission(2L, "model.user", 2, 1L, "MODEL", "model.user", null);
        PermissionDTO action = permission(3L, "model.user.read", 3, 2L, "MODEL", "model.user", "read");
        PermissionDTO flatAction = permission(4L, "qo.quote.read", null, null, "quote", "qo_quote_common", "read");
        flatAction.setExtension(Map.of(
            "displayGroup", "报价管理",
            "displayGroupOrder", 10,
            "displayOrder", 10,
            "focusedRolePermission", true
        ));
        when(permissionService.findAllActive()).thenReturn(List.of(module, resource, action, flatAction));

        PermissionMatrixDTO matrix = service.getMatrix(100L);

        assertThat(matrix.modules()).hasSize(2);
        assertThat(matrix.modules().get(1).moduleCode()).isEqualTo("quote");
        assertThat(matrix.modules().get(1).resources().get(0).resourceCode()).isEqualTo("qo_quote_common");
        assertThat(matrix.modules().get(1).resources().get(0).actions().get(0).extension())
            .containsEntry("displayGroup", "报价管理")
            .containsEntry("focusedRolePermission", true);
    }

    @Test
    void getMatrixPreservesGrantedVisibilityPermissionWithoutRecordMapping() {
        PermissionDTO module = permission(1L, "model", 1, null, "MODEL", null, null);
        PermissionDTO resource = permission(2L, "model.user", 2, 1L, "MODEL", "model.user", null);
        PermissionDTO action = permission(3L, "model.user.read", 3, 2L, "MODEL", "model.user", "read");
        PermissionDTO visibility = permission(4L, "qo.quote.material.read", null, null, "data", "qo.quote.material.read", "view");
        when(permissionService.findAllActive()).thenReturn(List.of(module, resource, action, visibility));
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of(4L));
        RoleDataScope fallbackScope = new RoleDataScope();
        fallbackScope.setResourceCode("qo.quote.material.read");
        fallbackScope.setActionCode("view");
        fallbackScope.setScopeType("team");
        when(dataScopeService.getScopesByRole(100L, 7L)).thenReturn(List.of(fallbackScope));
        when(policyService.getPoliciesByRoleId(7L)).thenReturn(Map.of());

        PermissionMatrixDTO matrix = service.getMatrixForRole(100L, 7L);

        var visibleAction = matrix.modules().stream()
            .flatMap(m -> m.resources().stream())
            .flatMap(r -> r.actions().stream())
            .filter(a -> "qo.quote.material.read".equals(a.code()))
            .findFirst().orElseThrow();
        assertThat(visibleAction.granted()).isTrue();
        assertThat(visibleAction.scopeType()).isNull();
        assertThat(visibleAction.action()).isEqualTo("view");
        assertThat(matrix.modules().stream()
            .flatMap(m -> m.resources().stream())
            .flatMap(r -> r.actions().stream()))
            .extracting(a -> a.code()).containsExactly("model.user.read", "qo.quote.material.read");
        verify(dataScopeService, never()).setScope(anyLong(), anyLong(), org.mockito.ArgumentMatchers.anyString(),
            org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void getMatrixFallsBackToFlatGrouping() {
        // No level=1 or level=2 — falls back to grouping by resourceType + resourceCode
        PermissionDTO p1 = permission(10L, "model.user.read", null, null, "MODEL", "model.user", "read");
        PermissionDTO p2 = permission(11L, "model.user.create", null, null, "MODEL", "model.user", "create");
        when(permissionService.findAllActive()).thenReturn(List.of(p1, p2));

        PermissionMatrixDTO matrix = service.getMatrix(100L);

        assertThat(matrix.modules()).hasSize(1);
        assertThat(matrix.modules().get(0).moduleCode()).isEqualTo("MODEL");
        // Standard ordering: read before create
        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).action()).isEqualTo("read");
        assertThat(matrix.modules().get(0).resources().get(0).actions().get(1).action()).isEqualTo("create");
    }

    @Test
    void getMatrixForRoleMarksGrantedAndIncludesScope() {
        PermissionDTO module = permission(1L, "model", 1, null, "MODEL", null, null);
        PermissionDTO resource = permission(2L, "model.user", 2, 1L, "MODEL", "model.user", null);
        PermissionDTO action = permission(3L, "model.user.read", 3, 2L, "MODEL", "model.user", "read");
        when(permissionService.findAllActive()).thenReturn(List.of(module, resource, action));
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of(3L));

        RoleDataScope scope = new RoleDataScope();
        scope.setResourceCode("model.user");
        scope.setActionCode("read");
        scope.setScopeType("dept");
        scope.setMergeStrategy("MAX");
        when(dataScopeService.getScopesByRole(100L, 7L)).thenReturn(List.of(scope));
        when(policyService.getPoliciesByRoleId(7L)).thenReturn(Map.of());

        PermissionMatrixDTO matrix = service.getMatrixForRole(100L, 7L);

        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).granted()).isTrue();
        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).scopeType()).isEqualTo("dept");
        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).mergeStrategy()).isEqualTo("MAX");
    }

    @Test
    void getMatrixForRoleSerializesJsonbPolicySchemaFromPgObject() throws SQLException {
        PermissionDTO module = permission(1L, "function.abac", 1, null, "function", "abac", "module");
        PermissionDTO resource = permission(2L, "function.abac_resource", 2, 1L, "function", "abac_resource", "resource");
        PermissionDTO action = permission(3L, "function.abac_resource.approve", 3, 2L, "function", "abac_resource", "approve");
        PGobject policySchema = new PGobject();
        policySchema.setType("jsonb");
        policySchema.setValue("{\"dynamicAbac\":{\"type\":\"rule-center\",\"label\":\"Dynamic ABAC\"}}");
        action.setPolicySchema(policySchema);

        when(permissionService.findAllActive()).thenReturn(List.of(module, resource, action));
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of(3L));
        when(dataScopeService.getScopesByRole(100L, 7L)).thenReturn(List.of());
        when(policyService.getPoliciesByRoleId(7L)).thenReturn(Map.of());

        PermissionMatrixDTO matrix = service.getMatrixForRole(100L, 7L);

        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).policySchema())
                .isEqualTo("{\"dynamicAbac\":{\"type\":\"rule-center\",\"label\":\"Dynamic ABAC\"}}");
    }

    @Test
    void getMatrixForRoleSerializesJsonbPolicySchemaFromMapWrapper() {
        PermissionDTO module = permission(1L, "function.abac", 1, null, "function", "abac", "module");
        PermissionDTO resource = permission(2L, "function.abac_resource", 2, 1L, "function", "abac_resource", "resource");
        PermissionDTO action = permission(3L, "function.abac_resource.approve", 3, 2L, "function", "abac_resource", "approve");
        action.setPolicySchema(Map.of(
                "type", "jsonb",
                "value", "{\"dynamicAbac\":{\"type\":\"rule-center\",\"label\":\"Dynamic ABAC\"}}",
                "null", false));

        when(permissionService.findAllActive()).thenReturn(List.of(module, resource, action));
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of(3L));
        when(dataScopeService.getScopesByRole(100L, 7L)).thenReturn(List.of());
        when(policyService.getPoliciesByRoleId(7L)).thenReturn(Map.of());

        PermissionMatrixDTO matrix = service.getMatrixForRole(100L, 7L);

        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).policySchema())
                .isEqualTo("{\"dynamicAbac\":{\"type\":\"rule-center\",\"label\":\"Dynamic ABAC\"}}");
    }

    @Test
    void getMatrixForRoleHandlesNullActionWithoutNpe() {
        PermissionDTO p1 = permission(10L, "weird.x", null, null, "OTHER", "weird.x", null);
        when(permissionService.findAllActive()).thenReturn(List.of(p1));
        when(rolePermissionService.getPermissionIdsByRoleId(7L)).thenReturn(Set.of());
        when(dataScopeService.getScopesByRole(100L, 7L)).thenReturn(List.of());
        when(policyService.getPoliciesByRoleId(7L)).thenReturn(Map.of());

        PermissionMatrixDTO matrix = service.getMatrixForRole(100L, 7L);

        assertThat(matrix.modules()).isNotEmpty();
        assertThat(matrix.modules().get(0).resources().get(0).actions().get(0).action()).isEqualTo("unknown");
    }

    @Test
    void batchUpdateRolePermissionsHandlesEmptyAndNull() {
        service.batchUpdateRolePermissions(7L, null);
        service.batchUpdateRolePermissions(7L, List.of());

        verify(rolePermissionService, never()).assignPermissionsToRole(anyLong(), anyList());
        verify(rolePermissionService, never()).removePermission(anyLong(), anyLong());
    }

    @Test
    void batchUpdateRolePermissionsAssignsAndRevokes() {
        PermissionGrantRequest grant = new PermissionGrantRequest(50L, true);
        PermissionGrantRequest revoke = new PermissionGrantRequest(51L, false);

        service.batchUpdateRolePermissions(7L, List.of(grant, revoke));

        verify(rolePermissionService).assignPermissionsToRole(7L, List.of(50L));
        verify(rolePermissionService).removePermission(7L, 51L);
    }

    @Test
    void batchUpdateRolePermissionsSkipsAssignWhenNoneGranted() {
        PermissionGrantRequest revoke = new PermissionGrantRequest(51L, false);

        service.batchUpdateRolePermissions(7L, List.of(revoke));

        verify(rolePermissionService, never()).assignPermissionsToRole(anyLong(), anyList());
        verify(rolePermissionService).removePermission(7L, 51L);
    }
}

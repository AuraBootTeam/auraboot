package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.decision.dto.DecisionFactCatalogDTO;
import com.auraboot.framework.decision.dto.DecisionFactDTO;
import com.auraboot.framework.decision.dto.DecisionFactEntityDTO;
import com.auraboot.framework.decision.service.DecisionModelFieldService;
import com.auraboot.framework.decision.service.DecisionUsageIndexService;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.exception.ConflictException;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.rbac.entity.RolePermission;
import com.auraboot.framework.rbac.mapper.RolePermissionMapper;
import com.auraboot.framework.rbac.service.UserRoleService;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.beans.factory.ObjectProvider;
import org.postgresql.util.PGobject;

import java.sql.SQLException;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit tests for {@link PermissionPolicyServiceImpl}.
 */
@ExtendWith(MockitoExtension.class)
class PermissionPolicyServiceImplTest {
    @org.mockito.Mock
    private com.auraboot.framework.permission.service.RoleAuthorizationWriteLock authorizationWriteLock;
    @Test
    void conditionGuardsCacheKeyEmbedsTenantMemberPermissionAndTheDataAccessEpoch() throws NoSuchMethodException {
        var key = PermissionPolicyServiceImpl.class
                .getMethod("getConditionGuards", Long.class, String.class)
                .getAnnotation(org.springframework.cache.annotation.Cacheable.class)
                .key();
        assertThat(key).contains("DataAccessCacheEpoch").contains("getCurrentTenantId").contains("#memberId").contains("#permissionCode");
    }


    @Mock
    private RolePermissionMapper rolePermissionMapper;

    @Mock
    private PermissionMapper permissionMapper;

    @Mock
    private PermissionSnapshotCache permissionSnapshotCache;

    @Mock
    private UserRoleService userRoleService;

    @Mock
    private ObjectProvider<DecisionUsageIndexService> usageIndexServiceProvider;

    @Mock
    private DecisionUsageIndexService usageIndexService;

    @Mock
    private DecisionModelFieldService decisionModelFieldService;

    @Spy
    private ObjectMapper objectMapper = new ObjectMapper();

    @InjectMocks
    private PermissionPolicyServiceImpl service;

    @BeforeEach
    void setUp() {
        MetaContext.setContext(100L, 1L, "u", "t");
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    void getEffectivePolicyReturnsNullWhenNoRoles() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of());

        assertThat(service.getEffectivePolicy(1L, "model.user.update")).isNull();
        verify(permissionSnapshotCache, never()).resolvePermissionDefinition(any(), anyString());
    }

    @Test
    void getEffectivePolicyReusesCurrentMembersCachedRoleSnapshot() {
        MetaContext.setMemberId(1L);
        when(permissionSnapshotCache.getUserRoleIds(100L, 1L, 1L)).thenReturn(List.of());

        assertThat(service.getEffectivePolicy(1L, "model.user.update")).isNull();

        verify(permissionSnapshotCache).getUserRoleIds(100L, 1L, 1L);
        verify(userRoleService, never()).getRoleIdsByMemberIdAndTenantId(any(), any());
    }

    @Test
    void getEffectivePolicyReturnsNullWhenPermissionMissing() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L));
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.user.update")).thenReturn(null);

        assertThat(service.getEffectivePolicy(1L, "model.user.update")).isNull();
    }

    @Test
    void getEffectivePolicyReturnsSinglePolicyWhenOneRoleMatches() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L));

        Permission perm = new Permission();
        perm.setId(50L);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.user.update")).thenReturn(perm);

        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        rp.setConditions(Map.of("maxAmount", 1000));

        Map<String, Object> result = service.getEffectivePolicy(1L, "model.user.update");

        assertThat(result).containsEntry("maxAmount", 1000);
    }

    @Test
    void getEffectivePolicyMergesMaxNumericAcrossRoles() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L, 8L));
        Permission perm = new Permission();
        perm.setId(50L);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.user.update")).thenReturn(perm);

        RolePermission rp1 = new RolePermission();
        rp1.setId(900L);
        RolePermission rp2 = new RolePermission();
        rp2.setId(901L);

        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class)))
                .thenReturn(rp1, rp2);
        rp1.setConditions(Map.of("maxAmount", 1000, "minAmount", 50, "approval", false, "regions", List.of("NA")));
        rp2.setConditions(Map.of("maxAmount", 5000, "minAmount", 100, "approval", true, "regions", List.of("EU")));

        Map<String, Object> result = service.getEffectivePolicy(1L, "model.user.update");

        assertThat(((Number) result.get("maxAmount")).doubleValue()).isEqualTo(5000d);
        assertThat(((Number) result.get("minAmount")).doubleValue()).isEqualTo(50d);
        assertThat(result.get("approval")).isEqualTo(true);
        @SuppressWarnings("unchecked")
        List<Object> regions = (List<Object>) result.get("regions");
        assertThat(regions).containsExactlyInAnyOrder("NA", "EU");
    }

    @Test
    void getEffectivePolicyReturnsNullWhenAllPoliciesEmpty() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L));
        Permission perm = new Permission();
        perm.setId(50L);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.user.update")).thenReturn(perm);

        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class)))
                .thenReturn(null); // no rp binding

        assertThat(service.getEffectivePolicy(1L, "model.user.update")).isNull();
    }

    @Test
    void getConditionGuardsIncludesRuleCenterConditionsJson() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L));
        Permission perm = new Permission();
        perm.setId(50L);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.invoice.approve")).thenReturn(perm);
        RolePermissionMapper.RolePermissionConditionAstRow row =
                new RolePermissionMapper.RolePermissionConditionAstRow();
        row.setId(900L);
        row.setConditionAstJson(null);
        row.setConditionsJson("{\"dynamicAbac\":{\"ruleBinding\":{\"bindingKind\":\"DECISION_REF\"}}}");
        when(rolePermissionMapper.findConditionAstGrants(List.of(7L), 50L)).thenReturn(List.of(row));

        List<com.auraboot.framework.permission.service.PermissionPolicyService.ConditionGuard> guards =
                service.getConditionGuards(1L, "model.invoice.approve");

        assertThat(guards).hasSize(1);
        assertThat(guards.get(0).conditionsJson()).contains("dynamicAbac");
        assertThat(service.loadedConditionGuard(perm,row.getId(),row.getConditionAstJson(),row.getConditionsJson()))
                .isEqualTo(guards.get(0));
    }

    @Test
    void getPolicySchemaReturnsNullWhenPermissionMissing() {
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.user.update")).thenReturn(null);

        assertThat(service.getPolicySchema("model.user.update")).isNull();
    }

    @Test
    void getPolicySchemaReturnsParsedMap() {
        Permission perm = new Permission();
        perm.setPolicySchema("{\"maxAmount\":{\"type\":\"number\"}}");
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.user.update")).thenReturn(perm);

        Map<String, Object> schema = service.getPolicySchema("model.user.update");

        assertThat(schema).containsKey("maxAmount");
    }

    @Test
    void getPolicySchemaReturnsParsedMapFromPgObject() throws SQLException {
        PGobject policySchema = new PGobject();
        policySchema.setType("jsonb");
        policySchema.setValue("{\"dynamicAbac\":{\"type\":\"rule-center\"}}");
        Permission perm = new Permission();
        perm.setPolicySchema(policySchema);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "function.case.approve")).thenReturn(perm);

        Map<String, Object> schema = service.getPolicySchema("function.case.approve");

        assertThat(schema).containsKey("dynamicAbac");
        assertThat(schema.get("dynamicAbac")).isInstanceOf(Map.class);
        assertThat(((Map<?, ?>) schema.get("dynamicAbac")).get("type")).isEqualTo("rule-center");
    }

    @Test
    void getPolicySchemaReturnsParsedMapFromJsonbMapWrapper() {
        Permission perm = new Permission();
        perm.setPolicySchema(Map.of(
                "type", "jsonb",
                "value", "{\"dynamicAbac\":{\"type\":\"rule-center\"}}",
                "null", false));
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "function.case.approve")).thenReturn(perm);

        Map<String, Object> schema = service.getPolicySchema("function.case.approve");

        assertThat(schema).containsKey("dynamicAbac");
        assertThat(schema.get("dynamicAbac")).isInstanceOf(Map.class);
        assertThat(((Map<?, ?>) schema.get("dynamicAbac")).get("type")).isEqualTo("rule-center");
    }

    @Test
    void snapshotRejectsMalformedStoredValuesButAcceptsAnUnconfiguredGrant() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        for (Object value : List.of(List.of("invalid"), "[]")) {
            rp.setConditions(value);
            assertThatThrownBy(() -> service.getPolicySnapshot(7L, 50L))
                    .isInstanceOf(IllegalStateException.class);
        }
        rp.setConditions(null);
        assertThat(service.getPolicySnapshot(7L, 50L).values()).isEmpty();
        assertThat(service.getPolicySnapshot(7L, 50L).revision()).isEqualTo("grant-900:1");
        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
    }

    @Test
    void staleOrForeignSnapshotCannotWritePolicyOrUsageReferences() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(3L);
        rp.setConditions(Map.of("maxAmount", 400));
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);

        for (String revision : List.of("grant-900:2", "other-grant:3", "invalid")) {
            assertThatThrownBy(() -> service.savePolicySnapshot(7L, 50L, revision, Map.of("maxAmount", 999)))
                    .isInstanceOf(ConflictException.class);
        }
        assertThat(service.getPolicySnapshot(7L, 50L).values()).containsEntry("maxAmount", 400);
        assertThat(service.getPolicySnapshot(7L, 50L).revision()).isEqualTo("grant-900:3");
        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
        verify(usageIndexService, never()).refreshSource(anyString(), anyString());
    }

    @Test
    void missingSnapshotCannotReadOrWriteGrant() {
        assertThatThrownBy(() -> service.savePolicySnapshot(7L, 50L, null, Map.of()))
                .isInstanceOf(ConflictException.class);
        verify(rolePermissionMapper, never()).selectOne(any(LambdaQueryWrapper.class));
        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
    }

    @Test
    void setPolicyRejectsGrantRemovedBetweenReadAndUpdate() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("revoked-grant");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(rolePermissionMapper.update(eq(rp), any())).thenReturn(0);

        assertThatThrownBy(() -> service.setPolicy(7L, 50L, Map.of("maxAmount", 1000)))
                .isInstanceOf(ConflictException.class);

        verify(usageIndexService, never()).refreshSource(anyString(), anyString());
    }

    @Test
    void snapshotSaveJoinsAuthorizationMutationBeforeReadingTheGrant() {
        RolePermission grant = new RolePermission();
        grant.setId(900L);
        grant.setPid("grant-900");
        grant.setPolicyRevision(1L);
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(grant);
        when(rolePermissionMapper.update(eq(grant), any())).thenReturn(1);

        service.savePolicySnapshot(7L, 50L, "grant-900:1", Map.of("maxAmount", 400));

        var order = org.mockito.Mockito.inOrder(authorizationWriteLock, rolePermissionMapper);
        order.verify(authorizationWriteLock).mutate();
        order.verify(rolePermissionMapper).selectOne(any(LambdaQueryWrapper.class));
        order.verify(rolePermissionMapper).update(eq(grant), any());
    }

    @Test
    void setPolicyWritesJsonViaMapper() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(rolePermissionMapper.update(eq(rp), any())).thenReturn(1);

        service.setPolicy(7L, 50L, Map.of("maxAmount", 1000));

        verify(rolePermissionMapper).update(eq(rp), any());
        assertThat(rp.getConditions())
                .isInstanceOf(Map.class)
                .asInstanceOf(org.assertj.core.api.InstanceOfAssertFactories.MAP)
                .containsEntry("maxAmount", 1000);
    }

    @Test
    void setPolicyValidatesRuleCenterAbacAndRefreshesPermissionPolicyUsageIndex() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("rp-abac-900");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(rolePermissionMapper.update(eq(rp), any())).thenReturn(1);
        when(usageIndexServiceProvider.getIfAvailable()).thenReturn(usageIndexService);

        service.setPolicy(7L, 50L, Map.of("dynamicAbac", Map.of(
                "decisionBinding", Map.of(
                        "decisionCode", "permission_amount_guard",
                        "versionPolicy", "LATEST_PUBLISHED",
                        "timeoutMs", 50,
                        "fallbackPolicy", Map.of("mode", "FAIL_CLOSED")),
                "expectedMatched", true)));

        verify(rolePermissionMapper).update(eq(rp), any());
        assertThat(rp.getConditions())
                .isInstanceOf(Map.class)
                .asInstanceOf(org.assertj.core.api.InstanceOfAssertFactories.MAP)
                .containsKey("dynamicAbac");
        verify(usageIndexService).refreshSource("PERMISSION_POLICY", "rp-abac-900");
    }

    @Test
    void setPolicyRejectsInvalidRuleCenterAbacShape() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("rp-abac-900");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);

        assertThatThrownBy(() -> service.setPolicy(7L, 50L, Map.of("dynamicAbac", Map.of(
                "decisionBinding", Map.of("versionPolicy", "LATEST_PUBLISHED")))))
                .isInstanceOf(RootUnCheckedException.class)
                .hasMessageContaining("decisionCode is required");

        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
    }

    @Test
    void setPolicyAcceptsRuleCenterInputMappingFromFactCatalog() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("rp-abac-900");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(rolePermissionMapper.update(eq(rp), any())).thenReturn(1);
        when(permissionMapper.selectById(50L)).thenReturn(permissionWithFactCatalogModel("wd_leave_request"));
        when(decisionModelFieldService.getFactCatalog("wd_leave_request"))
                .thenReturn(factCatalog("wd_leave_request", "record", "data.wd_req_days", true));

        service.setPolicy(7L, 50L, Map.of("dynamicAbac", Map.of(
                "ruleBinding", Map.of(
                        "bindingKind", "DECISION_REF",
                        "decisionBinding", Map.of(
                                "decisionCode", "permission_leave_guard",
                                "inputMappings", List.of(Map.of(
                                        "input", "days",
                                        "source", Map.of(
                                                "kind", "FIELD",
                                                "scope", "record",
                                                "path", "data.wd_req_days"))))))));

        verify(rolePermissionMapper).update(eq(rp), any());
    }

    @Test
    void setPolicyRejectsRuleCenterInputMappingOutsideFactCatalog() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("rp-abac-900");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(permissionMapper.selectById(50L)).thenReturn(permissionWithFactCatalogModel("wd_leave_request"));
        when(decisionModelFieldService.getFactCatalog("wd_leave_request"))
                .thenReturn(factCatalog("wd_leave_request", "record", "data.wd_req_days", true));

        assertThatThrownBy(() -> service.setPolicy(7L, 50L, Map.of("dynamicAbac", Map.of(
                "ruleBinding", Map.of(
                        "bindingKind", "DECISION_REF",
                        "decisionBinding", Map.of(
                                "decisionCode", "permission_leave_guard",
                                "inputMappings", List.of(Map.of(
                                        "input", "secret",
                                        "source", Map.of(
                                                "kind", "FIELD",
                                                "scope", "record",
                                                "path", "data.secret")))))))))
                .isInstanceOf(RootUnCheckedException.class)
                .hasMessageContaining("not available in permission ABAC fact catalog");

        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
    }

    @Test
    void setPolicyRejectsRuleCenterInputMappingFromMaskedFactCatalogField() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("rp-abac-900");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(permissionMapper.selectById(50L)).thenReturn(permissionWithFactCatalogModel("wd_leave_request"));
        when(decisionModelFieldService.getFactCatalog("wd_leave_request"))
                .thenReturn(factCatalog("wd_leave_request", "record", "data.salary", true, true));

        assertThatThrownBy(() -> service.setPolicy(7L, 50L, Map.of("dynamicAbac", Map.of(
                "ruleBinding", Map.of(
                        "bindingKind", "DECISION_REF",
                        "decisionBinding", Map.of(
                                "decisionCode", "permission_salary_guard",
                                "inputMappings", List.of(Map.of(
                                        "input", "salary",
                                        "source", Map.of(
                                                "kind", "FIELD",
                                                "scope", "record",
                                                "path", "data.salary")))))))))
                .isInstanceOf(RootUnCheckedException.class)
                .hasMessageContaining("masked")
                .hasMessageContaining("record.data.salary");

        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
    }

    @Test
    void setPolicyRejectsRuleCenterFieldSourceWhenDeclaredFactCatalogHasNoFields() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        rp.setPid("rp-abac-900");
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        when(permissionMapper.selectById(50L)).thenReturn(permissionWithFactCatalogModel("wd_leave_request"));
        when(decisionModelFieldService.getFactCatalog("wd_leave_request")).thenReturn(new DecisionFactCatalogDTO());

        assertThatThrownBy(() -> service.setPolicy(7L, 50L, Map.of("dynamicAbac", Map.of(
                "ruleBinding", Map.of(
                        "bindingKind", "DECISION_REF",
                        "decisionBinding", Map.of(
                                "decisionCode", "permission_leave_guard",
                                "inputMappings", List.of(Map.of(
                                        "input", "days",
                                        "source", Map.of(
                                                "kind", "FIELD",
                                                "scope", "record",
                                                "path", "data.wd_req_days")))))))))
                .isInstanceOf(RootUnCheckedException.class)
                .hasMessageContaining("not available in permission ABAC fact catalog");

        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
    }

    @Test
    void getConditionGuardsMarksMaskedRuleCenterInputMappingInvalidForRuntimeDeny() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L));
        Permission perm = permissionWithFactCatalogModel("wd_leave_request");
        perm.setId(50L);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.leave.approve")).thenReturn(perm);
        when(decisionModelFieldService.getFactCatalog("wd_leave_request"))
                .thenReturn(factCatalog("wd_leave_request", "record", "data.salary", true, true));
        RolePermissionMapper.RolePermissionConditionAstRow row =
                new RolePermissionMapper.RolePermissionConditionAstRow();
        row.setId(900L);
        row.setConditionsJson("""
                {
                  "dynamicAbac": {
                    "ruleBinding": {
                      "bindingKind": "DECISION_REF",
                      "decisionBinding": {
                        "decisionCode": "permission_salary_guard",
                        "inputMappings": [{
                          "input": "salary",
                          "source": {
                            "kind": "FIELD",
                            "scope": "record",
                            "path": "data.salary"
                          }
                        }]
                      }
                    }
                  }
                }
                """);
        when(rolePermissionMapper.findConditionAstGrants(List.of(7L), 50L)).thenReturn(List.of(row));

        List<com.auraboot.framework.permission.service.PermissionPolicyService.ConditionGuard> guards =
                service.getConditionGuards(1L, "model.leave.approve");

        assertThat(guards).hasSize(1);
        assertThat(guards.get(0).validationError())
                .contains("masked")
                .contains("record.data.salary");
        assertThat(service.loadedConditionGuard(perm,row.getId(),row.getConditionAstJson(),row.getConditionsJson()))
                .isEqualTo(guards.get(0));
    }

    @Test
    void getConditionGuardsMarksLowPermissionHiddenInputMappingInvalidForRuntimeDeny() {
        when(userRoleService.getRoleIdsByMemberIdAndTenantId(1L, 100L)).thenReturn(List.of(7L));
        Permission perm = permissionWithFactCatalogModel("wd_leave_request");
        perm.setId(50L);
        when(permissionSnapshotCache.resolvePermissionDefinition(100L, "model.leave.approve")).thenReturn(perm);
        when(decisionModelFieldService.getFactCatalog("wd_leave_request"))
                .thenReturn(factCatalog("wd_leave_request", "record", "data.wd_req_days", true));
        RolePermissionMapper.RolePermissionConditionAstRow row =
                new RolePermissionMapper.RolePermissionConditionAstRow();
        row.setId(901L);
        row.setConditionsJson("""
                {
                  "dynamicAbac": {
                    "ruleBinding": {
                      "bindingKind": "DECISION_REF",
                      "decisionBinding": {
                        "decisionCode": "permission_salary_guard",
                        "inputMappings": [{
                          "input": "salary",
                          "source": {
                            "kind": "FIELD",
                            "scope": "record",
                            "path": "data.salary"
                          }
                        }]
                      }
                    }
                  }
                }
                """);
        when(rolePermissionMapper.findConditionAstGrants(List.of(7L), 50L)).thenReturn(List.of(row));

        List<com.auraboot.framework.permission.service.PermissionPolicyService.ConditionGuard> guards =
                service.getConditionGuards(1L, "model.leave.approve");

        assertThat(guards).hasSize(1);
        assertThat(guards.get(0).validationError())
                .contains("record.data.salary")
                .contains("not available in permission ABAC fact catalog");
    }

    @Test
    void setPolicyRejectsMissingGrantInsteadOfAcknowledgingAnUnappliedRule() {
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(null);

        assertThatThrownBy(() -> service.setPolicy(7L, 50L, Map.of("k", "v")))
                .isInstanceOf(RootUnCheckedException.class);

        verify(rolePermissionMapper, never()).update(any(RolePermission.class), any());
        verify(usageIndexService, never()).refreshSource(anyString(), anyString());
    }

    @Test
    void getPolicyReturnsNullWhenConditionsBlank() {
        RolePermission rp = new RolePermission();
        rp.setId(900L);
        rp.setPid("grant-900");
        rp.setPolicyRevision(1L);
        when(rolePermissionMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(rp);
        rp.setConditions(null);

        assertThat(service.getPolicy(7L, 50L)).isNull();
    }

    @Test
    void getPoliciesByRoleIdReturnsEmptyMapWhenNoRows() {
        when(rolePermissionMapper.findByRole(7L)).thenReturn(List.of());

        assertThat(service.getPoliciesByRoleId(7L)).isEmpty();
    }

    @Test
    void getPoliciesByRoleIdParsesEachRow() {
        RolePermission row = new RolePermission();
        row.setPermissionId(50L);
        row.setConditions(Map.of("maxAmount", 1000));
        when(rolePermissionMapper.findByRole(7L)).thenReturn(List.of(row));

        Map<Long, Map<String, Object>> result = service.getPoliciesByRoleId(7L);

        assertThat(result).containsOnlyKeys(50L);
        assertThat(result.get(50L)).containsEntry("maxAmount", 1000);
    }

    @Test
    void getPoliciesByRoleIdSkipsBlankConditions() {
        RolePermission row = new RolePermission();
        row.setPermissionId(50L);
        row.setConditions(Map.of());
        when(rolePermissionMapper.findByRole(7L)).thenReturn(List.of(row));

        assertThat(service.getPoliciesByRoleId(7L)).isEmpty();
    }

    private Permission permissionWithFactCatalogModel(String modelCode) {
        Permission permission = new Permission();
        permission.setPolicySchema(Map.of(
                "dynamicAbac", Map.of(
                        "type", "rule-center",
                        "fieldCatalogModelCode", modelCode)));
        return permission;
    }

    private DecisionFactCatalogDTO factCatalog(String modelCode, String scope, String path, boolean visible) {
        return factCatalog(modelCode, scope, path, visible, false);
    }

    private DecisionFactCatalogDTO factCatalog(
            String modelCode,
            String scope,
            String path,
            boolean visible,
            boolean masked) {
        DecisionFactCatalogDTO catalog = new DecisionFactCatalogDTO();
        DecisionFactEntityDTO entity = new DecisionFactEntityDTO();
        entity.setModelCode(modelCode);
        entity.setScope(scope);
        DecisionFactDTO fact = new DecisionFactDTO();
        fact.setScope(scope);
        fact.setPath(path);
        fact.setFactKey(scope + "." + path);
        fact.setVisible(visible);
        fact.setMasked(masked);
        entity.getFacts().add(fact);
        catalog.getEntities().add(entity);
        return catalog;
    }
}

package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DataTypeMapping;
import com.auraboot.framework.meta.dto.MetaModelDTO;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.organization.service.OrganizationService;
import com.auraboot.framework.permission.engine.model.DataScopeCondition;
import com.auraboot.framework.permission.entity.RoleDataScope;
import com.auraboot.framework.permission.event.RolePermissionChangedEvent;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.permission.mapper.RoleDataScopeMapper;
import com.auraboot.framework.rbac.mapper.UserRoleMapper;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import org.springframework.context.ApplicationEventPublisher;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Unit tests for {@link DataScopeServiceImpl}.
 *
 * <p>Uses reflection to populate the @Lazy-injected fields that Mockito's
 * {@code @InjectMocks} normally handles via field injection.
 */
@ExtendWith(MockitoExtension.class)
class DataScopeServiceImplTest {
    @org.mockito.Mock
    private com.auraboot.framework.permission.service.RoleAuthorizationWriteLock authorizationWriteLock;


    @Test
    void invalidScopeCannotBePersistedOrPromotedToAll() {
        for (String invalid : new String[] {null, "", "own", "share", "tem", "ALL"}) {
            assertThatThrownBy(() -> service.setScope(100L, 7L, "quote", "read", invalid, "MAX"))
                    .isInstanceOfSatisfying(RootUnCheckedException.class,
                            e -> assertThat(e.getResponseCode()).isEqualTo(ResponseCode.BadParam));
        }
        verifyNoInteractions(roleDataScopeMapper);
    }

    @Test
    void invalidMergeStrategyCannotBePersisted() {
        assertThatThrownBy(() -> service.setScope(100L, 7L, "quote", "read", "self", "widest"))
                .isInstanceOfSatisfying(RootUnCheckedException.class,
                        e -> assertThat(e.getResponseCode()).isEqualTo(ResponseCode.BadParam));
        verifyNoInteractions(roleDataScopeMapper);
    }

    @Test
    void corruptStoredScopeFailsInsteadOfGrantingAllRows() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope corrupt = new RoleDataScope();
        corrupt.setScopeType("tem");
        corrupt.setMergeStrategy("MAX");
        when(roleDataScopeMapper.findByRoleIdsAndResource(List.of(7L), "quote", "read"))
                .thenReturn(List.of(corrupt));
        assertThatThrownBy(() -> service.resolveScope(5L, "quote", "read"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Mock
    private RoleDataScopeMapper roleDataScopeMapper;
    @Mock
    private com.auraboot.framework.rbac.mapper.RoleMapper roleMapper;


    @Mock
    private UserRoleMapper userRoleMapper;

    @Mock
    private TenantMemberMapper tenantMemberMapper;

    @Mock
    private ApplicationEventPublisher eventPublisher;

    @Mock
    private DataScopeCacheEvictor dataScopeCacheEvictor;

    @Mock
    private OrganizationService organizationService;

    @Mock
    private MetaModelService metaModelService;

    @Mock
    private com.auraboot.framework.organization.service.TeamMemberService teamMemberService;

    @InjectMocks
    private DataScopeServiceImpl service;

    @BeforeEach
    void setUp() throws Exception {
        MetaContext.setContext(100L, 1L, "u-pid", "tester");
        // The @Lazy fields are package-private @Autowired by Spring; @InjectMocks
        // populates them by name when types match. Ensure both are set explicitly.
        var orgField = DataScopeServiceImpl.class.getDeclaredField("organizationService");
        orgField.setAccessible(true);
        orgField.set(service, organizationService);
        var metaField = DataScopeServiceImpl.class.getDeclaredField("metaModelService");
        metaField.setAccessible(true);
        metaField.set(service, metaModelService);
        var teamField = DataScopeServiceImpl.class.getDeclaredField("teamMemberService");
        teamField.setAccessible(true);
        teamField.set(service, teamMemberService);
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    void resolveScopeReturnsNotConfiguredWhenNoRoles() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of());

        DataScopeCondition condition = service.resolveScope(5L, "model.user", "read");

        assertThat(condition.scopeType()).isEqualTo("not_configured");
    }

    @Test
    void resolveScopeReturnsNotConfiguredWhenNoScopeRows() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        when(roleDataScopeMapper.findByRoleIdsAndResource(List.of(7L), "model.user", "read")).thenReturn(List.of());

        assertThat(service.resolveScope(5L, "model.user", "read").scopeType()).isEqualTo("not_configured");
    }

    @Test
    void resolveScopeReturnsAllForAllScope() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("all");
        when(roleDataScopeMapper.findByRoleIdsAndResource(List.of(7L), "model.user", "read")).thenReturn(List.of(scope));

        assertThat(service.resolveScope(5L, "model.user", "read").scopeType()).isEqualTo("all");
    }

    @Test
    void resolveScopeReturnsNoneForNoneScope() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("none");
        when(roleDataScopeMapper.findByRoleIdsAndResource(List.of(7L), "model.user", "read")).thenReturn(List.of(scope));

        assertThat(service.resolveScope(5L, "model.user", "read").scopeType()).isEqualTo("none");
    }

    @Test
    void resolveScopeMergesMaxByDefault() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L, 8L));
        RoleDataScope a = new RoleDataScope();
        a.setScopeType("self");
        a.setMergeStrategy("MAX");
        RoleDataScope b = new RoleDataScope();
        b.setScopeType("all");
        b.setMergeStrategy("MAX");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(a, b));

        // MAX → all (more permissive)
        assertThat(service.resolveScope(5L, "model.user", "read").scopeType()).isEqualTo("all");
    }

    @Test
    void resolveScopeMergesMinWhenAnyRoleSetsMin() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L, 8L));
        RoleDataScope a = new RoleDataScope();
        a.setScopeType("self");
        a.setMergeStrategy("MIN");
        RoleDataScope b = new RoleDataScope();
        b.setScopeType("all");
        b.setMergeStrategy("MAX");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(a, b));

        // MIN → self (least permissive)
        assertThat(service.resolveScope(5L, "model.user", "read").scopeType()).isEqualTo("self");
    }

    @Test
    void resolveScopeBuildsSelfConditionWithDefaultOwnerField() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("self");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        // No model config — null path uses default
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.scopeType()).isEqualTo("self");
        assertThat(c.ownerField()).isEqualTo("created_by");
        assertThat(c.ownerValue()).isEqualTo(1L); // current userId from MetaContext
    }

    @Test
    void resolveScopeUsesCustomOwnerFieldFromExtension() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("self");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));

        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.of(ModelDefinition.builder().build()));
        MetaModelDTO modelDto = MetaModelDTO.builder()
                .extension(Map.of("dataScope", Map.of("ownerField", "owner_user_id")))
                .build();
        when(metaModelService.findExtensionByCode("model.user")).thenReturn(modelDto.getExtension());

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.ownerField()).isEqualTo("owner_user_id");
    }

    @Test
    void resolveScopeFallsBackToSelfWhenMemberMissing() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("dept");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        when(tenantMemberMapper.selectById(5L)).thenReturn(null);
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.scopeType()).isEqualTo("self");
    }

    @Test
    void resolveScopeFallsBackToSelfWhenEmployeeMissing() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("dept");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        TenantMember m = new TenantMember();
        m.setId(5L);
        m.setPid("member-pid");
        when(tenantMemberMapper.selectById(5L)).thenReturn(m);
        when(organizationService.getEmployeeByMemberPid("member-pid")).thenReturn(null);
        lenient().when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());

        assertThat(service.resolveScope(5L, "model.user", "read").scopeType()).isEqualTo("self");
    }

    @Test
    void resolveScopeBuildsDeptConditionWithMembersDept() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("dept");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        TenantMember m = new TenantMember();
        m.setId(5L);
        m.setPid("member-pid");
        when(tenantMemberMapper.selectById(5L)).thenReturn(m);
        when(organizationService.getEmployeeByMemberPid("member-pid"))
                .thenReturn(Map.of("org_emp_dept_id", "dept-1"));
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.scopeType()).isEqualTo("dept");
        assertThat(c.deptPids()).containsExactly("dept-1");
    }

    @Test
    void resolveScopeBuildsTeamConditionFromMembershipsAndDeclaredTeamField() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("team");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        TenantMember m = new TenantMember();
        m.setId(5L);
        m.setPid("member-pid");
        m.setTenantId(100L);
        m.setUserId(1L);
        when(tenantMemberMapper.selectById(5L)).thenReturn(m);
        when(teamMemberService.getTeamPidsByUserId(1L, 100L)).thenReturn(List.of("team-1", "team-2"));
        when(metaModelService.getModelDefinition("model.task")).thenReturn(Optional.of(ModelDefinition.builder().build()));
        when(metaModelService.findExtensionByCode("model.task")).thenReturn(MetaModelDTO.builder()
                .extension(Map.of("dataScope", Map.of("teamField", "org_team_pid")))
                .build().getExtension());

        DataScopeCondition c = service.resolveScope(5L, "model.task", "read");

        assertThat(c.scopeType()).isEqualTo("team");
        assertThat(c.deptField()).isEqualTo("org_team_pid");
        assertThat(c.deptPids()).containsExactlyInAnyOrder("team-1", "team-2");
    }

    @Test
    void teamScopeWithoutDeclaredTeamFieldFailsClosed() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("team");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.scopeType()).isEqualTo("none");
    }

    @Test
    void teamScopeWithNoMembershipsFallsBackToSelfOutsideHistoricalEvaluation() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("team");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        TenantMember m = new TenantMember();
        m.setId(5L);
        m.setPid("member-pid");
        m.setTenantId(100L);
        m.setUserId(1L);
        when(tenantMemberMapper.selectById(5L)).thenReturn(m);
        when(teamMemberService.getTeamPidsByUserId(1L, 100L)).thenReturn(List.of());
        when(metaModelService.getModelDefinition("model.task")).thenReturn(Optional.of(ModelDefinition.builder().build()));
        when(metaModelService.findExtensionByCode("model.task")).thenReturn(MetaModelDTO.builder()
                .extension(Map.of("dataScope", Map.of("teamField", "org_team_pid")))
                .build().getExtension());

        DataScopeCondition c = service.resolveScope(5L, "model.task", "read");
        assertThat(c.scopeType()).isEqualTo("self");

        DataScopeCondition historical = service.resolveHistoricalScope(5L, "model.task", "read");
        assertThat(historical.scopeType()).isEqualTo("none");
    }

    @Test
    void teamScopeWinsMaxMergeOverDept() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L, 8L));
        RoleDataScope dept = new RoleDataScope();
        dept.setScopeType("dept");
        dept.setMergeStrategy("MAX");
        RoleDataScope team = new RoleDataScope();
        team.setScopeType("team");
        team.setMergeStrategy("MAX");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString()))
                .thenReturn(List.of(dept, team));
        TenantMember m = new TenantMember();
        m.setId(5L);
        m.setPid("member-pid");
        m.setTenantId(100L);
        m.setUserId(1L);
        when(tenantMemberMapper.selectById(5L)).thenReturn(m);
        when(teamMemberService.getTeamPidsByUserId(1L, 100L)).thenReturn(List.of("team-1"));
        when(metaModelService.getModelDefinition("model.task")).thenReturn(Optional.of(ModelDefinition.builder().build()));
        when(metaModelService.findExtensionByCode("model.task")).thenReturn(MetaModelDTO.builder()
                .extension(Map.of("dataScope", Map.of("teamField", "org_team_pid")))
                .build().getExtension());

        // MAX takes the higher-priority TEAM condition (documented merge rule)
        assertThat(service.resolveScope(5L, "model.task", "read").scopeType()).isEqualTo("team");
    }

    @Test
    void resolveScopeBuildsDeptAndSubConditionUsingOrg() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("dept_and_sub");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        TenantMember m = new TenantMember();
        m.setId(5L);
        m.setPid("member-pid");
        when(tenantMemberMapper.selectById(5L)).thenReturn(m);
        when(organizationService.getEmployeeByMemberPid("member-pid"))
                .thenReturn(Map.of("org_emp_dept_id", "dept-1"));
        when(organizationService.getDeptAndSubPids("dept-1")).thenReturn(List.of("dept-1", "dept-1.1"));
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.scopeType()).isEqualTo("dept_and_sub");
        assertThat(c.deptPids()).containsExactlyInAnyOrder("dept-1", "dept-1.1");
    }

    @Test
    void resolveScopeUsesOwnerDerivedDepartmentWhenConfigured() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("dept_and_sub");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString()))
                .thenReturn(List.of(scope));
        TenantMember member = new TenantMember();
        member.setPid("member-pid");
        when(tenantMemberMapper.selectById(5L)).thenReturn(member);
        when(organizationService.getEmployeeByMemberPid("member-pid"))
                .thenReturn(Map.of("org_emp_dept_id", "dept-1"));
        when(organizationService.getDeptAndSubPids("dept-1"))
                .thenReturn(List.of("dept-1", "dept-1.1"));
        when(metaModelService.getModelDefinition("crm_opportunity_common"))
                .thenReturn(Optional.of(ModelDefinition.builder().build()));
        when(metaModelService.findExtensionByCode("crm_opportunity_common")).thenReturn(
                MetaModelDTO.builder().extension(Map.of("dataScope", Map.of(
                        "ownerField", "crm_opp_owner",
                        "departmentOwnerField", "crm_opp_owner"))).build().getExtension());
        when(metaModelService.getFieldDataType("crm_opportunity_common", "crm_opp_owner"))
                .thenReturn(DataTypeMapping.builder().javaType("String").build());

        DataScopeCondition condition = service.resolveScope(5L, "crm_opportunity_common", "read");

        assertThat(condition.deptField()).isEqualTo("org_emp_dept_id");
        assertThat(condition.deptOwnerField()).isEqualTo("crm_opp_owner");
        assertThat(condition.deptPids()).containsExactly("dept-1", "dept-1.1");
    }

    @Test
    void ownerDepartmentMembershipFailsClosedWhenOwnerOrEmployeeLinkMissing() {
        assertThat(service.isOwnerInDepartments(null, List.of("dept-1"))).isFalse();
        assertThat(service.isOwnerInDepartments("user-pid", List.of())).isFalse();
        when(organizationService.getEmployeeByUserPid("missing-user")).thenReturn(null);
        assertThat(service.isOwnerInDepartments("missing-user", List.of("dept-1"))).isFalse();
    }

    @Test
    void ownerDepartmentMembershipUsesAuthoritativeEmployeeDepartment() {
        when(organizationService.getEmployeeByUserPid("user-pid"))
                .thenReturn(Map.of("org_emp_dept_id", "dept-1.1"));

        assertThat(service.isOwnerInDepartments("user-pid", List.of("dept-1", "dept-1.1")))
                .isTrue();
        assertThat(service.isOwnerInDepartments("user-pid", List.of("dept-2"))).isFalse();
    }

    // ---- SELF owner value must match the owner COLUMN type (2026-06-28 Quote/BOM incident) ----
    // A varchar/ULID ownerField (e.g. crm_acc_owner) compared against the numeric userId produced
    // "operator does not exist: character varying = bigint" -> self-scoped list 500. The self value
    // must be chosen by the owner column's declared type: numeric -> userId, string -> userPid.

    @Test void employeeReadScopeRequiresItsOwnCurrentOwner() {
        MetaContext.setMemberId(5L);
        com.auraboot.framework.permission.service.DigitalEmployeeSubject employee = (tenant, user, member) ->
                java.util.Optional.of(new com.auraboot.framework.permission.service.DigitalEmployeeSubject.Binding(501L, "sales"));
        org.springframework.test.util.ReflectionTestUtils.setField(service, "employeeSubject", employee);
        var owner = new com.auraboot.framework.rbac.entity.Role();
        when(roleMapper.findEmployeeGrantOwner(100L, 1L, 5L, 7L, 501L, "sales")).thenReturn(owner).thenReturn(null);
        when(roleDataScopeMapper.findByTenantAndRole(100L, 7L)).thenReturn(List.of());
        assertThat(service.resolveOrdinaryReadScopeForRole(5L, 7L, "quote").scopeType()).isEqualTo("not_configured");
        assertThat(service.resolveOrdinaryReadScopeForRole(5L, 7L, "quote").scopeType()).isEqualTo("none");
    }

    @Test void ordinaryReadLegacyNullRequiresAQualifiedOwnerAndNoMalformedOverride() {
        MetaContext.setMemberId(5L);
        var owner = new com.auraboot.framework.rbac.entity.Role();
        when(roleMapper.findEffectiveGrantOwner(100L,1L,5L,7L)).thenReturn(owner);
        when(roleDataScopeMapper.findByTenantAndRole(100L,7L)).thenReturn(List.of());
        assertThat(service.resolveOrdinaryReadScopeForRole(5L,7L,"quote").scopeType()).isEqualTo("not_configured");
        assertThat(service.resolveScopeForRole(5L,7L,"quote","read","quote").scopeType()).isEqualTo("none");
        var malformed = new RoleDataScope(); malformed.setResourceCode("quote"); malformed.setActionCode("read");
        when(roleDataScopeMapper.findByTenantAndRole(100L,7L)).thenReturn(List.of(malformed));
        assertThat(service.resolveOrdinaryReadScopeForRole(5L,7L,"quote").scopeType()).isEqualTo("none");
        when(roleMapper.findEffectiveGrantOwner(100L,1L,5L,7L)).thenReturn(null);
        assertThat(service.resolveOrdinaryReadScopeForRole(5L,7L,"quote").scopeType()).isEqualTo("none");
    }

    private void stubSelfScope(String resourceCode, String ownerField) {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("self");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        when(metaModelService.getModelDefinition(resourceCode)).thenReturn(Optional.of(ModelDefinition.builder().build()));
        MetaModelDTO modelDto = MetaModelDTO.builder()
                .extension(Map.of("dataScope", Map.of("ownerField", ownerField)))
                .build();
        when(metaModelService.findExtensionByCode(resourceCode)).thenReturn(modelDto.getExtension());
    }

    @Test
    void selfScopeUsesUserPidForStringOwnerColumn() {
        stubSelfScope("crm_account_common", "crm_acc_owner");
        when(metaModelService.getFieldDataType("crm_account_common", "crm_acc_owner"))
                .thenReturn(DataTypeMapping.builder().javaType("String").build());

        DataScopeCondition c = service.resolveScope(5L, "crm_account_common", "read");

        assertThat(c.scopeType()).isEqualTo("self");
        assertThat(c.ownerField()).isEqualTo("crm_acc_owner");
        assertThat(c.ownerValue()).isEqualTo("u-pid"); // current userPid, not the numeric userId
    }

    @Test
    void selfScopeKeepsUserIdForNumericOwnerColumn() {
        stubSelfScope("crm_account_common", "crm_acc_owner_id");
        when(metaModelService.getFieldDataType("crm_account_common", "crm_acc_owner_id"))
                .thenReturn(DataTypeMapping.builder().javaType("Long").build());

        DataScopeCondition c = service.resolveScope(5L, "crm_account_common", "read");

        assertThat(c.ownerValue()).isEqualTo(1L);
    }

    @Test
    void selfScopeFallsBackToUserIdWhenOwnerColumnTypeUnknown() {
        // created_by default: a system column, not a declared meta field -> lookup throws.
        // Fall back to the numeric userId (created_by stores userId on platform tables).
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("self");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());
        when(metaModelService.getFieldDataType("model.user", "created_by"))
                .thenThrow(new RuntimeException("Field not found: created_by"));

        DataScopeCondition c = service.resolveScope(5L, "model.user", "read");

        assertThat(c.ownerValue()).isEqualTo(1L);
    }

    @Test
    void selfScopeFailsSecureWhenStringOwnerColumnButNoUserPid() {
        MetaContext.clear();
        MetaContext.setContext(100L, 1L, null, "tester");
        stubSelfScope("crm_account_common", "crm_acc_owner");
        when(metaModelService.getFieldDataType("crm_account_common", "crm_acc_owner"))
                .thenReturn(DataTypeMapping.builder().javaType("String").build());

        DataScopeCondition c = service.resolveScope(5L, "crm_account_common", "read");

        // No pid to compare against a string owner column: deny rather than emit broken SQL
        assertThat(c.scopeType()).isEqualTo("none");
    }

    private void ownedWriteTarget() {
        var role=new com.auraboot.framework.rbac.entity.Role();role.setId(7L);role.setTenantId(100L);
        when(roleMapper.selectById(7L)).thenReturn(role);
    }

    @Test void internalWriterCannotSelectAnotherTenantOrRole() {
        assertThatThrownBy(()->service.removeScope(101L,7L,"orders","read"))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        var role=new com.auraboot.framework.rbac.entity.Role();role.setTenantId(101L);
        when(roleMapper.selectById(7L)).thenReturn(role);
        assertThatThrownBy(()->service.setScope(100L,7L,"orders","read","all","MAX"))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        verifyNoInteractions(roleDataScopeMapper);
    }

    @Test
    void setScopeUpdatesExistingRow() {
        ownedWriteTarget();
        RoleDataScope existing = new RoleDataScope();
        existing.setId(900L);
        existing.setScopeType("self");
        when(roleDataScopeMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(existing);

        service.setScope(100L, 7L, "model.user", "read", "all", "MAX");

        ArgumentCaptor<RoleDataScope> captor = ArgumentCaptor.forClass(RoleDataScope.class);
        verify(roleDataScopeMapper).updateById(captor.capture());
        assertThat(captor.getValue().getScopeType()).isEqualTo("all");
        assertThat(captor.getValue().getMergeStrategy()).isEqualTo("MAX");
        verify(dataScopeCacheEvictor).evictAfterCommit();
        ArgumentCaptor<RolePermissionChangedEvent> eventCaptor =
                ArgumentCaptor.forClass(RolePermissionChangedEvent.class);
        verify(eventPublisher).publishEvent(eventCaptor.capture());
        assertThat(eventCaptor.getValue().getRoleId()).isEqualTo(7L);
        assertThat(eventCaptor.getValue().getOperation()).isEqualTo("UPDATE");
    }

    @Test
    void setScopeInsertsWhenNoRowExists() {
        ownedWriteTarget();
        when(roleDataScopeMapper.selectOne(any(LambdaQueryWrapper.class))).thenReturn(null);

        service.setScope(100L, 7L, "model.user", "read", "self", null);

        ArgumentCaptor<RoleDataScope> captor = ArgumentCaptor.forClass(RoleDataScope.class);
        verify(roleDataScopeMapper).insert(captor.capture());
        assertThat(captor.getValue().getScopeType()).isEqualTo("self");
        assertThat(captor.getValue().getMergeStrategy()).isEqualTo("MAX"); // default
        assertThat(captor.getValue().getPid()).isNotBlank();
        verify(dataScopeCacheEvictor).evictAfterCommit();
    }

    @Test
    void invalidScopeNeverTouchesEvictionOrEventChannel() {
        assertThatThrownBy(() -> service.setScope(100L, 7L, "quote", "read", "own", "MAX"))
                .isInstanceOf(RootUnCheckedException.class);
        verifyNoInteractions(dataScopeCacheEvictor, eventPublisher);
    }

    @Test
    void removeScopeDelegatesToMapper() {
        ownedWriteTarget();
        service.removeScope(100L, 7L, "model.user", "read");

        verify(roleDataScopeMapper).delete(any(LambdaQueryWrapper.class));
        verify(dataScopeCacheEvictor).evictAfterCommit();
        verify(eventPublisher).publishEvent(any(RolePermissionChangedEvent.class));
    }

    @Test
    void getScopesByRoleDelegatesToMapper() {
        when(roleDataScopeMapper.findByTenantAndRole(100L, 7L)).thenReturn(List.of(new RoleDataScope()));

        assertThat(service.getScopesByRole(100L, 7L)).hasSize(1);
    }
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"member", "employee", "department", "tree"})
    void historicalDepartmentDoesNotFallBackToSelf(String missing) {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("tree".equals(missing) ? "dept_and_sub" : "dept");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        if (!"member".equals(missing)) {
            TenantMember member = new TenantMember();
            member.setId(5L);
            member.setPid("history-member");
            when(tenantMemberMapper.selectById(5L)).thenReturn(member);
            if (!"employee".equals(missing)) {
                when(organizationService.getEmployeeByMemberPid("history-member")).thenReturn(
                        "department".equals(missing) ? Map.of() : Map.of("org_emp_dept_id", "dept-1"));
                if ("tree".equals(missing)) when(organizationService.getDeptAndSubPids("dept-1")).thenReturn(List.of());
            }
        }
        assertThat(service.resolveHistoricalScope(5L, "model.user", "read").scopeType()).isEqualTo("none");
    }

    @Test
    void historicalDepartmentUsesCurrentOrganizationOnEveryResolution() {
        when(userRoleMapper.findRoleIdsByMemberId(5L)).thenReturn(List.of(7L));
        RoleDataScope scope = new RoleDataScope();
        scope.setScopeType("dept");
        when(roleDataScopeMapper.findByRoleIdsAndResource(any(), anyString(), anyString())).thenReturn(List.of(scope));
        TenantMember member = new TenantMember();
        member.setId(5L);
        member.setPid("history-member");
        when(tenantMemberMapper.selectById(5L)).thenReturn(member);
        when(organizationService.getEmployeeByMemberPid("history-member")).thenReturn(
                Map.of("org_emp_dept_id", "dept-1"), Map.of("org_emp_dept_id", "dept-2"));
        when(metaModelService.getModelDefinition("model.user")).thenReturn(Optional.empty());
        assertThat(service.resolveHistoricalScope(5L, "model.user", "read").deptPids()).containsExactly("dept-1");
        assertThat(service.resolveHistoricalScope(5L, "model.user", "read").deptPids()).containsExactly("dept-2");
    }

    @Test
    void numericCreatorDepartmentLookupUsesCurrentTenantAndMembership() {
        TenantMember member = new TenantMember();
        member.setPid("creator-member");
        when(tenantMemberMapper.findByTenantIdAndUserId(100L, 77L)).thenReturn(member);
        when(organizationService.getEmployeeByMemberPid("creator-member")).thenReturn(
                Map.of("org_emp_dept_id", "dept-a"), Map.of("org_emp_dept_id", "dept-b"));
        assertThat(service.isCreatorInDepartments(77L, List.of("dept-a"))).isTrue();
        assertThat(service.isCreatorInDepartments(77L, List.of("dept-a"))).isFalse();
        MetaContext.setContext(200L, 1L, "u-pid", "tester");
        assertThat(service.isCreatorInDepartments(77L, List.of("dept-a"))).isFalse();
        MetaContext.clear();
        assertThat(service.isCreatorInDepartments(77L, List.of("dept-a"))).isFalse();
    }

    @Test
    void numericCreatorWithoutEmployeeOrDepartmentIsDenied() {
        TenantMember member = new TenantMember();
        member.setPid("creator-member");
        when(tenantMemberMapper.findByTenantIdAndUserId(100L, 77L)).thenReturn(member);
        when(organizationService.getEmployeeByMemberPid("creator-member")).thenReturn(null, Map.of());
        assertThat(service.isCreatorInDepartments(77L, List.of("dept-a"))).isFalse();
        assertThat(service.isCreatorInDepartments(77L, List.of("dept-a"))).isFalse();
    }

    @Test
    void businessGrantScopeNeverBorrowsAnUnrelatedRoleScope() {
        MetaContext.setMemberId(5L);
        var role = new com.auraboot.framework.rbac.entity.Role(); role.setDefaultDataScopeType("self");
        when(roleMapper.findEffectiveGrantOwner(100L, 1L, 5L, 7L)).thenReturn(role);
        var unrelated = scope("other", "manage", "all");
        when(roleDataScopeMapper.findByTenantAndRole(100L, 7L)).thenReturn(List.of(unrelated));
        var result = service.resolveScopeForRole(5L, 7L, "inventory.receipt", "confirm", "receipt");
        assertThat(result.scopeType()).isEqualTo("self"); assertThat(result.ownerValue()).isEqualTo(1L);
        org.mockito.Mockito.verify(userRoleMapper, org.mockito.Mockito.never()).findRoleIdsByMemberId(any());
    }

    @Test
    void businessGrantExactOverrideWinsOverRoleDefault() {
        MetaContext.setMemberId(5L);
        var role = new com.auraboot.framework.rbac.entity.Role(); role.setDefaultDataScopeType("all");
        when(roleMapper.findEffectiveGrantOwner(100L, 1L, 5L, 7L)).thenReturn(role);
        when(roleDataScopeMapper.findByTenantAndRole(100L, 7L)).thenReturn(List.of(scope("inventory.receipt", "confirm", "none")));
        assertThat(service.resolveScopeForRole(5L, 7L, "inventory.receipt", "confirm", "receipt").scopeType()).isEqualTo("none");
    }

    @Test
    void missingDefaultAndUnknownScopeConfigurationDenyBusinessTargets() {
        MetaContext.setMemberId(5L);
        var role = new com.auraboot.framework.rbac.entity.Role();
        when(roleMapper.findEffectiveGrantOwner(100L, 1L, 5L, 7L)).thenReturn(role);
        when(roleDataScopeMapper.findByTenantAndRole(100L, 7L)).thenReturn(List.of());
        assertThat(service.resolveScopeForRole(5L, 7L, "inventory.receipt", "confirm", "receipt").scopeType()).isEqualTo("none");
        var entry = scope("inventory.receipt", "confirm", "all"); entry.setScopeConfig(Map.of("unrecognizedRestriction", "do not ignore"));
        when(roleDataScopeMapper.findByTenantAndRole(100L, 7L)).thenReturn(List.of(entry));
        assertThat(service.resolveScopeForRole(5L, 7L, "inventory.receipt", "confirm", "receipt").scopeType()).isEqualTo("none");
    }

    @Test
    void businessRoleResolutionRejectsAnotherSubjectAndInactiveMembership() {
        MetaContext.setMemberId(5L);
        assertThat(service.resolveScopeForRole(6L, 7L, "inventory.receipt", "confirm", "receipt").scopeType()).isEqualTo("none");
        assertThat(service.resolveScopeForRole(5L, 7L, "inventory.receipt", "confirm", "receipt").scopeType()).isEqualTo("none");
        org.mockito.Mockito.verifyNoInteractions(roleDataScopeMapper);
    }

    @Test void objectBoundActionsUseTheGrantOwnersExistingReadScopeWithoutWritingConfiguration() {
        MetaContext.setMemberId(5L);
        var role = new com.auraboot.framework.rbac.entity.Role(); role.setDefaultDataScopeType("all");
        when(roleMapper.findEffectiveGrantOwner(100L,1L,5L,7L)).thenReturn(role);
        when(roleDataScopeMapper.findByTenantAndRole(100L,7L)).thenReturn(List.of(scope("quote","read","self")));
        var result = service.resolveObjectBoundScopeForRole(5L,7L,"quote","manage","quote");
        assertThat(result.scopeType()).isEqualTo("self"); assertThat(result.ownerValue()).isEqualTo(1L);
        verify(userRoleMapper, never()).findRoleIdsByMemberId(any());
    }

    @Test void objectBoundActionOverridesAndMalformedRestrictionsNeverFallBackToReadAll() {
        MetaContext.setMemberId(5L);
        var role = new com.auraboot.framework.rbac.entity.Role();
        when(roleMapper.findEffectiveGrantOwner(100L,1L,5L,7L)).thenReturn(role);
        var denied = scope("quote","manage","none");
        when(roleDataScopeMapper.findByTenantAndRole(100L,7L)).thenReturn(List.of(scope("quote","read","all"),denied));
        assertThat(service.resolveObjectBoundScopeForRole(5L,7L,"quote","manage","quote").scopeType()).isEqualTo("none");
        denied.setScopeType("all");denied.setScopeConfig(Map.of("unknownRestriction",true));
        assertThat(service.resolveObjectBoundScopeForRole(5L,7L,"quote","manage","quote").scopeType()).isEqualTo("none");
    }

    @Test void objectBoundLegacyNullRequiresTheExactActiveRoleAndPreservesReadNone() {
        MetaContext.setMemberId(5L);
        when(roleMapper.findEffectiveGrantOwner(100L,1L,5L,7L)).thenReturn(new com.auraboot.framework.rbac.entity.Role());
        when(roleDataScopeMapper.findByTenantAndRole(100L,7L)).thenReturn(List.of());
        assertThat(service.resolveObjectBoundScopeForRole(5L,7L,"quote","manage","quote").scopeType()).isEqualTo("not_configured");
        assertThat(service.resolveScopeForRole(5L,7L,"quote","manage","quote").scopeType()).isEqualTo("none");
        when(roleDataScopeMapper.findByTenantAndRole(100L,7L)).thenReturn(List.of(scope("quote","read","none")));
        assertThat(service.resolveObjectBoundScopeForRole(5L,7L,"quote","manage","quote").scopeType()).isEqualTo("none");
        when(roleMapper.findEffectiveGrantOwner(100L,1L,5L,7L)).thenReturn(null);
        assertThat(service.resolveObjectBoundScopeForRole(5L,7L,"quote","manage","quote").scopeType()).isEqualTo("none");
    }

    private static RoleDataScope scope(String resource, String action, String type) {
        var scope = new RoleDataScope(); scope.setResourceCode(resource); scope.setActionCode(action); scope.setScopeType(type); return scope;
    }

    @Test
    void resolveScopeCacheKeyEmbedsTheDataAccessEpoch() throws NoSuchMethodException {
        var key = DataScopeServiceImpl.class
                .getMethod("resolveScope", Long.class, String.class, String.class)
                .getAnnotation(org.springframework.cache.annotation.Cacheable.class)
                .key();
        assertThat(key).contains("T(com.auraboot.framework.meta.cache.DataAccessCacheEpoch).current()");
        // A permission-affecting event (PermissionCacheEvictionListener) advances the epoch,
        // so the member-scoped condition key from before the event is never hit again even
        // before the after-commit region eviction runs.
        long before = com.auraboot.framework.meta.cache.DataAccessCacheEpoch.current();
        long after = com.auraboot.framework.meta.cache.DataAccessCacheEpoch.bump();
        assertThat(after).isGreaterThan(before);
    }

}

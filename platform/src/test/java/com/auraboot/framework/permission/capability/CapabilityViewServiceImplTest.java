package com.auraboot.framework.permission.capability;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.menu.mapper.MenuMapper;
import com.auraboot.framework.permission.dto.PermissionDTO;
import com.auraboot.framework.permission.service.PermissionService;
import com.auraboot.framework.permission.service.RolePermissionService;
import com.auraboot.framework.plugin.dto.imports.CapabilityDefinitionDTO;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class CapabilityViewServiceImplTest {

    private final com.auraboot.framework.permission.service.RoleAuthorizationAuthoringAccess authoringAccess = mock(com.auraboot.framework.permission.service.RoleAuthorizationAuthoringAccess.class);
    private final PermissionService permissionService = mock(PermissionService.class);
    private final CapabilityRegistryService registry = mock(CapabilityRegistryService.class);
    private final RolePermissionService rolePermissionService = mock(RolePermissionService.class);
    private final MenuMapper menuMapper = mock(MenuMapper.class);
    private final CapabilityResolver resolver = new CapabilityResolver();
    private final com.auraboot.framework.rbac.mapper.RoleMapper roles = mock(com.auraboot.framework.rbac.mapper.RoleMapper.class);
    private final com.auraboot.framework.tenant.service.TenantPreferenceService preferences = mock(com.auraboot.framework.tenant.service.TenantPreferenceService.class);
    private final CapabilityViewServiceImpl service =
            new CapabilityViewServiceImpl(mock(com.auraboot.framework.permission.service.RoleAuthorizationWriteLock.class), authoringAccess, permissionService, registry, resolver, rolePermissionService, menuMapper,
                    new com.auraboot.framework.application.tenant.ApplicationCatalogPolicy(preferences,"bom-quote"), roles);

    private com.fasterxml.jackson.databind.node.ObjectNode productCatalog() {
        var policy = new com.fasterxml.jackson.databind.ObjectMapper().createObjectNode();
        policy.put("version",1).put("applicationCode","bom-quote");
        policy.putArray("pluginIds");
        policy.putArray("menuCodes");policy.putArray("pageKeys");
        policy.putArray("capabilityCodes").add("current.cap.write");
        when(preferences.getPreference(42L,com.auraboot.framework.application.tenant.ApplicationCatalogPolicy.key("bom-quote"))).thenReturn(policy);
        MetaContext.setContext(42L,1L,"user","User");
        var active=List.of(perm(1L,"visible","current.record.write"),perm(2L,"hidden","legacy.record.read"),perm(3L,"shared","meta.command.execute"));
        when(permissionService.findAllActive()).thenReturn(active);
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(active);
        when(registry.listDeclarations(42L)).thenReturn(List.of(
                decl("current.cap.write","Current","current.record.write","meta.command.execute"),
                decl("legacy.cap.read","Legacy","legacy.record.read","meta.command.execute")));
        when(menuMapper.findAllActiveMenus()).thenReturn(List.of());
        return policy;
    }

    @Test void roleCapabilityCatalogSegregatesEditingAndPreservesExistingHiddenGrants() {
        var policy = productCatalog();
        policy.withArray("capabilityCodes").add("legacy.cap.read");
        var byRole = policy.putObject("roleCapabilityCodes");
        byRole.putArray("buyer").add("current.cap.write");
        byRole.putArray("tenant_admin").add("current.cap.write").add("legacy.cap.read");
        var role = new com.auraboot.framework.rbac.entity.Role();
        role.setTenantId(42L);
        role.setCode("buyer");
        when(roles.selectById(5L)).thenReturn(role);

        assertThat(service.resolveForRole(5L)).flatExtracting(CapabilityGroup::getCapabilities)
                .extracting(Capability::getCode).containsExactly("current.cap.write");
        assertThat(service.previewCapabilitySelection(5L, Set.of("current.cap.write")).revokedCodes()).isEmpty();
        assertThat(service.previewCapabilitySelection(5L, Set.of()).preservedCodes())
                .contains("legacy.record.read", "meta.command.execute");
        assertThatThrownBy(() -> service.previewCapabilitySelection(5L, Set.of("legacy.cap.read")))
                .isInstanceOf(com.auraboot.framework.exception.RootUnCheckedException.class);

        role.setCode("tenant_admin");
        assertThat(service.resolveForRole(5L)).flatExtracting(CapabilityGroup::getCapabilities)
                .extracting(Capability::getCode).containsExactlyInAnyOrder("current.cap.write", "legacy.cap.read");
    }

    @Test void productEditorPreservesHiddenBindingsAndTheirSharedDependencies() {
        productCatalog();
        var preview=service.previewCapabilitySelection(5L,Set.of());
        assertThat(preview.revokedCodes()).containsExactly("current.record.write");
        assertThat(preview.preservedCodes()).containsExactlyInAnyOrder("legacy.record.read","meta.command.execute");
        service.applyCapabilitySelection(5L,Set.of());
        verify(rolePermissionService).removePermissionsFromRoleByPids(5L,List.of("visible"));
        verify(rolePermissionService,org.mockito.Mockito.never()).assignPermissionsToRole(any(),any());
    }

    @Test void productCatalogHidesUnrelatedCandidatesAndRejectsTheirMutation() {
        productCatalog();
        assertThat(service.resolveForRole(5L)).flatExtracting(CapabilityGroup::getCapabilities)
                .extracting(Capability::getCode).containsExactly("current.cap.write");
        assertThatThrownBy(()->service.previewCapabilitySelection(5L,Set.of("legacy.cap.read")))
                .isInstanceOf(com.auraboot.framework.exception.RootUnCheckedException.class);
        assertThatThrownBy(()->service.previewCapabilitySelection(5L,Set.of(),Set.of("legacy.cap.read")))
                .isInstanceOf(com.auraboot.framework.exception.RootUnCheckedException.class);
        verifyNoInteractions(rolePermissionService);
    }

    @Test void directCapabilityWriteMustPassAdministrationAndTargetChecks() {
        org.mockito.Mockito.doThrow(new org.springframework.security.access.AccessDeniedException("administrator required"))
                .when(authoringAccess).requireWrite();
        assertThatThrownBy(() -> service.applyCapabilitySelection(5L, Set.of()))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        verifyNoInteractions(permissionService, rolePermissionService);
    }

    @Test void foreignRoleCannotBeWrittenEvenByAnAdministrator() {
        org.mockito.Mockito.doThrow(new org.springframework.security.access.AccessDeniedException("foreign role"))
                .when(authoringAccess).requireTarget(5L);
        assertThatThrownBy(() -> service.applyCapabilitySelection(5L, Set.of(), Set.of()))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        verifyNoInteractions(permissionService, rolePermissionService);
    }

    private static Menu menu(String name, String permissionCode) {
        Menu m = new Menu();
        m.setName(name);
        m.setPermissionCode(permissionCode);
        return m;
    }

    @AfterEach
    void clearContext() {
        MetaContext.clear();
    }

    private PermissionDTO perm(Long id, String pid, String code) {
        PermissionDTO d = new PermissionDTO();
        d.setId(id);
        d.setPid(pid);
        d.setCode(code);
        return d;
    }

    private PermissionDTO perm(Long id, String pid, String code, java.util.Map<String, Object> extension) {
        PermissionDTO d = perm(id, pid, code);
        d.setExtension(extension);
        return d;
    }

    private CapabilityDefinitionDTO decl(String code, String group, String... includes) {
        return CapabilityDefinitionDTO.builder().code(code).group(group).includes(List.of(includes)).build();
    }

    @Test
    void resolvesRoleCapabilitiesFromLivePermissionAndGrantData() {
        when(permissionService.findAllActive())
                .thenReturn(List.of(perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage")));
        when(permissionService.findRoleConfiguredPermissions(5L))
                .thenReturn(List.of(perm(1L, "p1", "crm.account.read"))); // only read granted
        when(registry.listDeclarations(any())).thenReturn(List.of(
                CapabilityDefinitionDTO.builder().code("crm.cap.account").group("客户管理").nameZhCN("维护客户资料").nameEn("Manage Customer Profiles")
                        .includes(List.of("crm.account.read", "crm.account.manage")).build()));
        when(menuMapper.findAllActiveMenus()).thenReturn(List.of());

        MetaContext.setContext(1L, 1L, "p", "u");
        List<CapabilityGroup> groups = service.resolveForRole(5L);

        CapabilityGroup group = groups.stream()
                .filter(g -> "客户管理".equals(g.getGroup())).findFirst().orElseThrow();
        Capability cap = group.getCapabilities().get(0);
        assertThat(cap.getCode()).isEqualTo("crm.cap.account");
        assertThat(cap.getLabel()).isEqualTo("维护客户资料");
        assertThat(cap.isGranted()).isFalse();
        assertThat(cap.getAuthorizationState()).isEqualTo("partial");
        assertThat(cap.getMissingCodes()).containsExactly("crm.account.manage");
        assertThat(cap.getLocalizedLabels()).containsEntry("en", "Manage Customer Profiles");
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
        assertThat(cap.isGranted()).isFalse(); // crm.account.manage not granted
    }

    @Test
    void annotatesUnlockedMenusDerivedFromIncludedCodes() {
        // R6: a capability is decorated with the menus it unlocks (menu.permissionCode ∈ includes),
        // so the v2 page can show "解锁菜单: …". Pure read-side derivation, no grant effect.
        when(permissionService.findAllActive())
                .thenReturn(List.of(perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "model.crm_account_common.read")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of());
        when(registry.listDeclarations(any())).thenReturn(List.of(
                CapabilityDefinitionDTO.builder().code("crm.cap.account_view").group("客户管理").nameZhCN("查看客户")
                        .includes(List.of("crm.account.read", "model.crm_account_common.read")).build()));
        when(menuMapper.findAllActiveMenus()).thenReturn(List.of(
                menu("客户", "crm.account.read"),          // unlocked by the capability
                menu("项目", "bom.project.read")));        // unrelated, must NOT appear

        MetaContext.setContext(1L, 1L, "p", "u");
        Capability cap = service.resolveForRole(5L).stream()
                .filter(g -> "客户".equals(g.getGroup())).findFirst().orElseThrow()
                .getCapabilities().get(0);

        assertThat(cap.getUnlockedMenus()).containsExactly("客户");
    }

    @Test
    void resolvesDisplayMetadataFromPermissionExtensions() {
        when(permissionService.findAllActive())
                .thenReturn(List.of(perm(1L, "p1", "qo.quote.read", java.util.Map.of(
                        "displayGroup", "报价管理",
                        "displayGroupOrder", 10,
                        "displayOrder", 10
                ))));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of());
        when(registry.listDeclarations(any())).thenReturn(List.of(
                CapabilityDefinitionDTO.builder().code("qo.cap.quote_view").group("报价单").nameZhCN("查看报价")
                        .includes(List.of("qo.quote.read")).build()));
        when(menuMapper.findAllActiveMenus()).thenReturn(List.of());

        MetaContext.setContext(1L, 1L, "p", "u");
        List<CapabilityGroup> groups = service.resolveForRole(5L);

        CapabilityGroup group = groups.get(0);
        Capability cap = group.getCapabilities().get(0);
        assertThat(group.getGroup()).isEqualTo("报价管理");
        assertThat(cap.getDisplayGroupOrder()).isEqualTo(10);
        assertThat(cap.getDisplayOrder()).isEqualTo(10);
    }

    @Test
    void applyingSelectionGrantsMissingAndRevokesDeselectedWithinUniverse() {
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("crm.cap.account", "客户管理", "crm.account.read", "crm.account.manage"),
                decl("crm.cap.lead", "线索", "crm.lead.read")));
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"),
                perm(2L, "p2", "crm.account.manage"),
                perm(3L, "p3", "crm.lead.read")));
        // role currently has account.read + lead.read
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"),
                perm(3L, "p3", "crm.lead.read")));

        MetaContext.setContext(1L, 1L, "p", "u");
        service.applyCapabilitySelection(5L, Set.of("crm.cap.account")); // select account, drop lead

        // desired = {account.read, account.manage}; current = {account.read, lead.read}
        // grant = {account.manage} -> id 2 ; revoke = universe ∩ current - desired = {lead.read} -> pid p3
        verify(rolePermissionService).assignPermissionsToRole(eq(5L),
                argThat(ids -> ids.size() == 1 && ids.contains(2L)));
        verify(rolePermissionService).removePermissionsFromRoleByPids(eq(5L),
                argThat(pids -> pids.size() == 1 && pids.contains("p3")));
    }

    @Test
    void leavesCodesThatDoNotFormACapabilityUntouched() {
        // a code with fewer than module.resource.action segments cannot be convention-derived into a
        // capability, so it stays outside the capability universe and is never touched by a save.
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("crm.cap.account", "客户管理", "crm.account.read", "crm.account.manage")));
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage"),
                perm(9L, "p9", "legacy_flag"))); // single segment -> not a capability
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage"),
                perm(9L, "p9", "legacy_flag")));

        MetaContext.setContext(1L, 1L, "p", "u");
        service.applyCapabilitySelection(5L, Set.of("crm.cap.account")); // complete selection

        // account codes desired & held, legacy_flag outside the universe -> no mutation at all
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }

    @Test
    void splittingStructureReleasePreservesExistingBindingsWithoutRegrantingThem() {
        var grants = List.of(perm(1L, "convert", "bom.convert.execute"),
                perm(2L, "release", "bom.structure.release"),
                perm(3L, "entry", "meta.command.execute"));
        when(permissionService.findAllActive()).thenReturn(grants);
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(grants);
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("bom.cap.convert", "BOM", "bom.convert.execute", "meta.command.execute"),
                decl("bom.cap.structure_release", "BOM", "bom.structure.release", "meta.command.execute")));
        MetaContext.setContext(1L, 1L, "p", "u");

        service.applyCapabilitySelection(5L, Set.of("bom.cap.convert", "bom.cap.structure_release"));

        // Existing conditions, validity windows and source references live on the original rows.
        // A directory split must not remove and recreate those rows as unrestricted grants.
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }

    @Test
    void selectingOnlyConversionForNewRoleDoesNotGrantStructureRelease() {
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "convert", "bom.convert.execute"),
                perm(2L, "release", "bom.structure.release"),
                perm(3L, "entry", "meta.command.execute")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of());
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("bom.cap.convert", "BOM", "bom.convert.execute", "meta.command.execute"),
                decl("bom.cap.structure_release", "BOM", "bom.structure.release", "meta.command.execute")));
        MetaContext.setContext(1L, 1L, "p", "u");

        service.applyCapabilitySelection(5L, Set.of("bom.cap.convert"));

        verify(rolePermissionService).assignPermissionsToRole(eq(5L),
                argThat(ids -> ids.size() == 2 && ids.containsAll(List.of(1L, 3L))));
        verify(rolePermissionService).validateCapabilityChanges(5L, List.of(1L, 3L), List.of());
        org.mockito.Mockito.verifyNoMoreInteractions(rolePermissionService);
    }

    @Test
    void readOnlyCapabilityGrantsReadCodesButNeverManage() {
        // R3: a viewer-tier capability (crm.cap.account_view = read + model-read, NO manage)
        // coexists with the editor-tier crm.cap.account (read + manage + model-read). Selecting
        // ONLY the read-only capability must grant the read codes but NEVER the manage code, so a
        // role (e.g. engineering / bom_operator) can resolve customer names without being able to
        // create/edit/delete customers. This is the positive+negative contract behind crm.cap.account_view.
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("crm.cap.account_view", "客户管理", "crm.account.read", "model.crm_account_common.read"),
                decl("crm.cap.account", "客户管理", "crm.account.read", "crm.account.manage", "model.crm_account_common.read")));
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"),
                perm(2L, "p2", "crm.account.manage"),
                perm(3L, "p3", "model.crm_account_common.read")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of()); // fresh role

        MetaContext.setContext(1L, 1L, "p", "u");
        service.applyCapabilitySelection(5L, Set.of("crm.cap.account_view")); // read-only only

        // positive: read (1) + model-read (3) granted; negative: manage (2) is NEVER granted
        verify(rolePermissionService).assignPermissionsToRole(eq(5L),
                argThat(ids -> ids.size() == 2 && ids.contains(1L) && ids.contains(3L) && !ids.contains(2L)));
    }

    @Test
    void partiallyGrantedResourceIsNotStrippedBySave() {
        // role holds only billing.license.read (e.g. granted earlier via the advanced matrix). The
        // convention-derived "billing.license" capability is NOT fully held, so it stays out of the
        // revoke universe and the partial read grant survives a capability save.
        when(registry.listDeclarations(any())).thenReturn(List.of());
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "billing.license.read"), perm(2L, "p2", "billing.license.manage")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of(
                perm(1L, "p1", "billing.license.read"))); // partial

        MetaContext.setContext(1L, 1L, "p", "u");
        service.applyCapabilitySelection(5L, Set.of()); // deselect everything

        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }
    @Test
    void businessSavePreservesFullyGrantedUndeclaredActions() {
        when(registry.listDeclarations(any())).thenReturn(List.of());
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "billing.license.read"), perm(2L, "p2", "billing.license.manage")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of(
                perm(1L, "p1", "billing.license.read"), perm(2L, "p2", "billing.license.manage")));
        MetaContext.setContext(1L, 1L, "p", "u");

        service.applyCapabilitySelection(5L, Set.of());

        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }

    @Test
    void rejectsUndeclaredCapabilitiesWithoutWriting() {
        when(registry.listDeclarations(any())).thenReturn(List.of());
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "billing.license.read")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of());
        MetaContext.setContext(1L, 1L, "p", "u");

        assertThatThrownBy(() -> service.applyCapabilitySelection(5L, Set.of("billing.license")))
                .isInstanceOf(com.auraboot.framework.exception.RootUnCheckedException.class);
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }

    @Test
    void previewAndApplyPreserveSharedActionsAndReportResultingPartialCapability() {
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("cap.edit", "Business", "crm.account.read", "crm.account.manage"),
                decl("cap.view", "Business", "crm.account.read")));
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage"),
                perm(3L, "p3", "legacy_flag")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage"),
                perm(3L, "p3", "legacy_flag")));
        when(menuMapper.findAllActiveMenus()).thenReturn(List.of(menu("Customers", "crm.account.read")));
        MetaContext.setContext(1L, 1L, "p", "u");

        CapabilitySelectionPreview preview = service.previewCapabilitySelection(5L, Set.of("cap.view"));
        assertThat(preview.grantedCodes()).isEmpty();
        assertThat(preview.revokedCodes()).containsExactly("crm.account.manage");
        assertThat(preview.preservedCodes()).containsExactly("legacy_flag");
        assertThat(preview.resultingCapabilities()).singleElement().satisfies(cap -> {
            assertThat(cap.getCode()).isEqualTo("cap.edit");
            assertThat(cap.getAuthorizationState()).isEqualTo("partial");
        });
        assertThat(preview.relatedMenus()).containsExactly("Customers");
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
        service.applyCapabilitySelection(5L, Set.of("cap.view"));
        verify(rolePermissionService).removePermissionsFromRoleByPids(5L, List.of("p2"));
    }

    @Test
    void unavailableDependencyRejectsWholeSelectionBeforeWriting() {
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("cap.invalid", "Business", "crm.account.read", "missing.code.read")));
        when(permissionService.findAllActive()).thenReturn(List.of(perm(1L, "p1", "crm.account.read")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of());
        MetaContext.setContext(1L, 1L, "p", "u");
        assertThatThrownBy(() -> service.applyCapabilitySelection(5L, Set.of("cap.invalid")))
                .isInstanceOf(com.auraboot.framework.exception.RootUnCheckedException.class);
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }

    @Test
    void partialRevocationRequiresExplicitIntentAndPreservesSelectedSharedActions() {
        when(registry.listDeclarations(any())).thenReturn(List.of(
                decl("cap.edit", "Business", "crm.account.read", "crm.account.manage", "crm.account.export"),
                decl("cap.view", "Business", "crm.account.read")));
        when(permissionService.findAllActive()).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage"),
                perm(3L, "p3", "crm.account.export")));
        when(permissionService.findRoleConfiguredPermissions(5L)).thenReturn(List.of(
                perm(1L, "p1", "crm.account.read"), perm(2L, "p2", "crm.account.manage")));
        MetaContext.setContext(1L, 1L, "p", "u");
        assertThat(service.previewCapabilitySelection(5L, Set.of("cap.view")).revokedCodes()).isEmpty();
        CapabilitySelectionPreview plan = service.previewCapabilitySelection(5L, Set.of("cap.view"), Set.of("cap.edit"));
        assertThat(plan.revokedCodes()).containsExactly("crm.account.manage");
        service.applyCapabilitySelection(5L, Set.of("cap.view"), Set.of("cap.edit"));
        verify(rolePermissionService).removePermissionsFromRoleByPids(5L, List.of("p2"));
    }

    @Test
    void rejectsConflictingGrantAndPartialRevokeIntentWithoutWrites() {
        MetaContext.setContext(1L, 1L, "p", "u");
        when(registry.listDeclarations(any())).thenReturn(List.of(decl("cap.view", "Business", "crm.account.read")));
        when(permissionService.findAllActive()).thenReturn(List.of(perm(1L, "p1", "crm.account.read")));
        assertThatThrownBy(() -> service.applyCapabilitySelection(5L, Set.of("cap.view"), Set.of("cap.view")))
                .isInstanceOf(com.auraboot.framework.exception.RootUnCheckedException.class);
        verify(rolePermissionService, org.mockito.Mockito.never()).assignPermissionsToRole(any(), any());
        verify(rolePermissionService, org.mockito.Mockito.never()).removePermissionsFromRoleByPids(any(), any());
    }

}

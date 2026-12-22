package com.auraboot.framework.dashboard.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.StatusConstants;
import com.auraboot.framework.dashboard.dto.DashboardCreateRequest;
import com.auraboot.framework.dashboard.dto.DashboardDTO;
import com.auraboot.framework.dashboard.dto.DashboardQueryRequest;
import com.auraboot.framework.dashboard.dto.DashboardUpdateRequest;
import com.auraboot.framework.dashboard.dto.MountMenuRequest;
import com.auraboot.framework.dashboard.dto.WorkbenchTemplateProvider;
import com.auraboot.framework.dashboard.entity.Dashboard;
import com.auraboot.framework.dashboard.mapper.DashboardMapper;
import com.auraboot.framework.dashboard.mapper.DashboardModuleMapper;
import com.auraboot.framework.exception.ValidationException;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.menu.service.MenuService;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.tenant.service.CurrentUserTeamResolver;
import com.auraboot.framework.versioning.service.VersionHistoryService;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
@DisplayName("DashboardServiceImpl")
class DashboardServiceImplTest {

    @Mock private DashboardMapper dashboardMapper;
    @Mock private DashboardModuleMapper dashboardModuleMapper;
    @Mock private VersionHistoryService versionHistoryService;
    @Mock private UserPermissionService userPermissionService;
    @Mock private CurrentUserTeamResolver currentUserTeamResolver;
    @Mock private MenuService menuService;
    @Mock private PermissionMapper permissionMapper;

    private final ObjectMapper objectMapper = new ObjectMapper();
    private DashboardServiceImpl service;

    @BeforeEach
    void setUp() {
        service = new DashboardServiceImpl(dashboardMapper, dashboardModuleMapper, objectMapper, versionHistoryService,
                userPermissionService, currentUserTeamResolver, menuService, permissionMapper, org.mockito.Mockito.mock(com.auraboot.framework.behavior.service.AnalyticsArtifactService.class));
        MetaContext.setContext(10L, 1L, "u-1", "user");
    }

    @Test
    void hidesPrivatePlansAndWithdrawnReportScreensFromReaders() throws Exception {
        Dashboard board = fixture("shared", "global", null);
        board.setCreatedBy("author");
        board.setLayoutConfig(objectMapper.readTree("""
                {"screen":{"slides":[{"items":[{"source":"report","ref":"abc"}]}],
                    "assets":[{"visualization":{"exploration":{"secret":true}}}]}}
                """));
        board.setWidgets(objectMapper.readTree("""
                [{"config":{"visualization":{"exploration":{"secret":true}}}}]
                """));
        when(dashboardMapper.findByPid("shared")).thenReturn(board);
        assertThrows(ValidationException.class, () -> service.findByPid("shared"));
        board.setStatus(StatusConstants.PUBLISHED);
        var reader = service.findByPid("shared");
        assertNull(reader.getWidgets().findValue("exploration"));
        assertNull(reader.getLayoutConfig().findValue("exploration"));
        assertEquals("abc", reader.getLayoutConfig().findValue("ref").asText());
        assertNotNull(board.getWidgets().findValue("exploration"));
        when(userPermissionService.hasPermission(1L, "report.definition.manage")).thenReturn(true);
        assertNotNull(service.findByPid("shared").getWidgets().findValue("exploration"));
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    void platformPluginUpgradeCanPublishOnlyCurrentTenantsGlobalDashboard() {
        Dashboard dashboard = new Dashboard();
        dashboard.setScope("global"); dashboard.setTenantId(10L); dashboard.setCreatedBy("school-owner");
        assertThrows(ValidationException.class, () -> org.springframework.test.util.ReflectionTestUtils
                .invokeMethod(service, "validateWriteAccess", dashboard));
        MetaContext.setSessionContext(null, null, "platform", null, null, "platform", 1);
        MetaContext.authorizePlatformPluginUpgrade();
        org.springframework.test.util.ReflectionTestUtils.invokeMethod(service, "validateWriteAccess", dashboard);
        dashboard.setTenantId(11L);
        assertThrows(ValidationException.class, () -> org.springframework.test.util.ReflectionTestUtils
                .invokeMethod(service, "validateWriteAccess", dashboard));
        dashboard.setTenantId(10L); dashboard.setScope("personal"); dashboard.setOwnerId("school-owner");
        assertThrows(ValidationException.class, () -> org.springframework.test.util.ReflectionTestUtils
                .invokeMethod(service, "validateWriteAccess", dashboard));
        dashboard.setScope("global"); MetaContext.clearPlatformPluginUpgrade();
        assertThrows(ValidationException.class, () -> org.springframework.test.util.ReflectionTestUtils
                .invokeMethod(service, "validateWriteAccess", dashboard));
    }

    @Test
    void boundDashboardAndWorkbenchUseReleaseWithoutLocalMetadataWrites() {
        var catalog = org.mockito.Mockito.mock(com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimeDefinitionCatalog", catalog);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        Dashboard contribution = fixture(null, "global", null);
        contribution.setCode("class_overview");
        contribution.setStatus(StatusConstants.PUBLISHED);
        contribution.setWidgets(objectMapper.createArrayNode().add(widget("student-count", 0, 1)));
        contribution.setExtension(objectMapper.createObjectNode().set("workbenchContribution",
                objectMapper.createObjectNode().put("enabled", true)));
        when(catalog.dashboards(10L, "aura-edu")).thenReturn(java.util.Optional.of(List.of(contribution)));
        var existing = fixture("wb", "workbench", "u-1");
        existing.setWidgets(objectMapper.createArrayNode());
        when(dashboardMapper.findWorkbench(10L, "u-1")).thenReturn(existing);

        assertEquals("class_overview", service.findByCode("class_overview").getCode());
        var workbench = service.getOrCreateWorkbench();
        assertEquals("workbench-contribution-class_overview-student-count", workbench.getWidgets().get(0).get("id").asText());
        verify(dashboardMapper, never()).findByCode(any(), any());
        verify(dashboardMapper, never()).findWorkbenchContributions(any());
        verify(dashboardMapper, never()).insertDashboard(any());
        verify(dashboardMapper, never()).updateDashboard(any());
    }

    @Test
    void existingWorkbenchOnTheOverlappingDefaultLayout_isShownOnTheCurrentRows_withoutWriting() {
        var existing = fixture("wb", "workbench", "u-1");
        existing.setWidgets(WorkbenchTemplateProvider.getDefaultWidgets(objectMapper));
        // the rows of the default template as shipped from 2026-10-05 to 2026-11-25
        ((ObjectNode) existing.getWidgets().get(1)).put("y", 1);
        ((ObjectNode) existing.getWidgets().get(2)).put("y", 1);
        ((ObjectNode) existing.getWidgets().get(3)).put("y", 4);
        when(dashboardMapper.findWorkbench(10L, "u-1")).thenReturn(existing);
        Dashboard contribution = fixture(null, "global", null);
        contribution.setCode("team_note");
        contribution.setStatus(StatusConstants.PUBLISHED);
        contribution.setWidgets(objectMapper.createArrayNode().add(widget("note", 0, 2)));
        when(dashboardMapper.findWorkbenchContributions(10L)).thenReturn(List.of(contribution));

        var workbench = service.getOrCreateWorkbench();

        var widgets = workbench.getWidgets();
        assertEquals(List.of("wb-stats", "wb-inbox", "wb-shortcuts", "wb-recent"),
                widgets.findValuesAsText("id").subList(0, 4));
        var rows = widgets.findValuesAsText("y").subList(0, 4).stream().map(Integer::parseInt).toList();
        assertEquals(List.of(0, 2, 2, 5), rows);
        // the contributed widget follows the bottom of the corrected cards, not their old bottom row
        assertEquals("workbench-contribution-team_note-note", widgets.get(4).get("id").asText());
        assertEquals(8, widgets.get(4).get("y").asInt());
        verify(dashboardMapper, never()).insertDashboard(any());
        verify(dashboardMapper, never()).updateDashboard(any());
    }

    @Test
    void boundDraftDashboardDoesNotFallBackToPublishedResidualMetadata() {
        var catalog = org.mockito.Mockito.mock(com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimeDefinitionCatalog", catalog);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        var draft = fixture(null, "global", null);
        draft.setCode("draft_count");
        when(catalog.dashboards(10L, "aura-edu")).thenReturn(java.util.Optional.of(List.of(draft)));
        assertThrows(ValidationException.class, () -> service.findByCode("draft_count"));
        verify(dashboardMapper, never()).findByCode(any(), any());
    }

    private Dashboard fixture(String pid, String scope, String ownerPid) {
        Dashboard d = new Dashboard();
        d.setId(100L);
        d.setPid(pid);
        d.setTenantId(10L);
        d.setCode("dash_" + pid);
        d.setTitle("Title");
        d.setScope(scope);
        d.setOwnerId(ownerPid);
        d.setStatus(StatusConstants.DRAFT);
        d.setCreatedBy("u-1");
        return d;
    }

    @Test
    @DisplayName("create rejects when title blank")
    void createRequiresTitle() {
        DashboardCreateRequest req = new DashboardCreateRequest();
        assertThrows(ValidationException.class, () -> service.create(req));
    }

    @Test
    @DisplayName("create rejects team scope without teamId")
    void createTeamScopeRequiresTeamId() {
        DashboardCreateRequest req = new DashboardCreateRequest();
        req.setTitle("t");
        req.setScope("team");
        assertThrows(ValidationException.class, () -> service.create(req));
    }

    @Test
    @DisplayName("create rejects when code already exists")
    void createCodeConflict() {
        DashboardCreateRequest req = new DashboardCreateRequest();
        req.setTitle("t");
        req.setCode("dup");
        when(dashboardMapper.countByCode(eq(10L), eq("dup"), eq(null))).thenReturn(1);
        assertThrows(ValidationException.class, () -> service.create(req));
    }

    @Test
    @DisplayName("create persists with default scope, generates code, records version")
    void createHappyPath() {
        DashboardCreateRequest req = new DashboardCreateRequest();
        req.setTitle("My Title");
        when(dashboardMapper.countByCode(any(), any(), any())).thenReturn(0);

        DashboardDTO dto = service.create(req);
        assertEquals("personal", dto.getScope());
        assertEquals("My Title", dto.getTitle());
        verify(dashboardMapper).insertDashboard(any(Dashboard.class));
        verify(versionHistoryService).recordVersion(eq("dashboard"), any(), eq("create"), eq(null));
    }

    @Test
    @DisplayName("create with isDefault=true clears existing personal default")
    void createClearsDefault() {
        DashboardCreateRequest req = new DashboardCreateRequest();
        req.setTitle("t");
        req.setIsDefault(true);
        when(dashboardMapper.countByCode(any(), any(), any())).thenReturn(0);

        service.create(req);
        verify(dashboardMapper).clearPersonalDefaultFlag(10L, "u-1");
    }

    @Test
    @DisplayName("findByPid returns null when missing")
    void findByPidMissing() {
        when(dashboardMapper.findByPid("none")).thenReturn(null);
        assertNull(service.findByPid("none"));
    }

    @Test
    @DisplayName("findByPid blocks non-owner of personal dashboard")
    void findByPidPersonalForbidden() {
        Dashboard d = fixture("p1", "personal", "u-other");
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        assertThrows(ValidationException.class, () -> service.findByPid("p1"));
    }

    @Test
    @DisplayName("findByPid allows global dashboard for any user")
    void findByPidGlobalAllowed() {
        Dashboard d = fixture("g1", "global", null);
        when(dashboardMapper.findByPid("g1")).thenReturn(d);
        assertNotNull(service.findByPid("g1"));
    }

    @Test
    @DisplayName("findByPid allows team dashboard for member")
    void findByPidTeamAllowed() {
        Dashboard d = fixture("t1", "team", null);
        d.setTeamId("team-x");
        d.setCreatedBy("u-other");
        when(dashboardMapper.findByPid("t1")).thenReturn(d);
        when(currentUserTeamResolver.resolveCurrentUserTeamIds()).thenReturn(List.of("team-x"));
        assertNotNull(service.findByPid("t1"));
    }

    @Test
    @DisplayName("findByPid blocks non-team-member")
    void findByPidTeamForbidden() {
        Dashboard d = fixture("t1", "team", null);
        d.setTeamId("team-x");
        d.setCreatedBy("u-other");
        when(dashboardMapper.findByPid("t1")).thenReturn(d);
        when(currentUserTeamResolver.resolveCurrentUserTeamIds()).thenReturn(List.of("other"));
        assertThrows(ValidationException.class, () -> service.findByPid("t1"));
    }

    @Test
    @DisplayName("findByCode returns null when missing")
    void findByCodeMissing() {
        when(dashboardMapper.findByCode(10L, "x")).thenReturn(null);
        assertNull(service.findByCode("x"));
    }

    @Test
    @DisplayName("update throws when missing")
    void updateMissing() {
        when(dashboardMapper.lockForUpdate("none")).thenReturn(null);
        assertThrows(ValidationException.class, () -> service.update("none", new DashboardUpdateRequest()));
    }

    @Test
    @DisplayName("update applies non-null fields and records version")
    void updateHappy() {
        Dashboard d = fixture("p1", "personal", "u-1");
        when(dashboardMapper.lockForUpdate("p1")).thenReturn(d);

        DashboardUpdateRequest req = new DashboardUpdateRequest();
        req.setTitle("New Title");
        req.setDescription("desc");
        req.setSortOrder(5);
        req.setIsDefault(true);

        DashboardDTO out = service.update("p1", req);
        assertEquals("New Title", out.getTitle());
        verify(dashboardMapper).updateDashboard(d);
        verify(dashboardMapper).clearPersonalDefaultFlag(10L, "u-1");
        verify(versionHistoryService).recordVersion(eq("dashboard"), eq("p1"), eq("update"), eq(null));
    }

    @Test
    @DisplayName("update blocks non-owner of personal dashboard")
    void updatePersonalForbidden() {
        Dashboard d = fixture("p1", "personal", "u-other");
        when(dashboardMapper.lockForUpdate("p1")).thenReturn(d);
        assertThrows(ValidationException.class, () -> service.update("p1", new DashboardUpdateRequest()));
    }

    @Test
    @DisplayName("update global blocked without DASHBOARD_MANAGE permission")
    void updateGlobalForbidden() {
        Dashboard d = fixture("g1", "global", null);
        d.setCreatedBy("u-other");
        when(dashboardMapper.lockForUpdate("g1")).thenReturn(d);
        when(userPermissionService.hasPermission(eq(1L), any(String.class))).thenReturn(false);
        assertThrows(ValidationException.class, () -> service.update("g1", new DashboardUpdateRequest()));
    }

    @Test
    @DisplayName("update global allowed with DASHBOARD_MANAGE permission")
    void updateGlobalAllowedWithPermission() {
        Dashboard d = fixture("g1", "global", null);
        d.setCreatedBy("u-other");
        when(dashboardMapper.lockForUpdate("g1")).thenReturn(d);
        when(userPermissionService.hasPermission(eq(1L), any(String.class))).thenReturn(true);
        DashboardDTO out = service.update("g1", new DashboardUpdateRequest());
        assertNotNull(out);
    }

    @Test
    @DisplayName("delete throws when missing")
    void deleteMissing() {
        when(dashboardMapper.findByPid("none")).thenReturn(null);
        assertThrows(ValidationException.class, () -> service.delete("none"));
    }

    @Test
    @DisplayName("delete soft-deletes when authorized")
    void deleteHappy() {
        Dashboard d = fixture("p1", "personal", "u-1");
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        service.delete("p1");
        verify(dashboardMapper).deleteById(100L);
    }

    @Test
    @DisplayName("getAccessibleDashboards delegates with team ids")
    void getAccessibleDashboards() {
        when(currentUserTeamResolver.resolveCurrentUserTeamIds()).thenReturn(List.of("t1"));
        when(dashboardMapper.findAccessibleDashboards(eq(10L), eq("u-1"), any(), any(), any(), any()))
                .thenReturn(List.of(fixture("p1", "personal", "u-1")));
        DashboardQueryRequest req = new DashboardQueryRequest();
        assertEquals(1, service.getAccessibleDashboards(req).size());
    }

    @Test
    @DisplayName("getPersonalDashboards delegates")
    void getPersonalDashboards() {
        when(dashboardMapper.findPersonalDashboards(10L, "u-1"))
                .thenReturn(List.of(fixture("p1", "personal", "u-1")));
        assertEquals(1, service.getPersonalDashboards().size());
    }

    @Test
    @DisplayName("getGlobalDashboards delegates")
    void getGlobalDashboards() {
        when(dashboardMapper.findGlobalDashboards(10L)).thenReturn(List.of(fixture("g1", "global", null)));
        assertEquals(1, service.getGlobalDashboards().size());
    }

    @Test
    @DisplayName("getDefaultDashboard returns null when none")
    void getDefaultNull() {
        when(currentUserTeamResolver.resolveCurrentUserTeamIds()).thenReturn(List.of());
        when(dashboardMapper.findDefaultDashboard(any(), any(), any())).thenReturn(null);
        assertNull(service.getDefaultDashboard());
    }

    @Test
    @DisplayName("getDefaultDashboard returns DTO when found")
    void getDefaultFound() {
        when(currentUserTeamResolver.resolveCurrentUserTeamIds()).thenReturn(List.of());
        when(dashboardMapper.findDefaultDashboard(any(), any(), any()))
                .thenReturn(fixture("p1", "personal", "u-1"));
        assertNotNull(service.getDefaultDashboard());
    }

    @Test
    @DisplayName("setAsDefault throws when missing")
    void setAsDefaultMissing() {
        when(dashboardMapper.findByPid("none")).thenReturn(null);
        assertThrows(ValidationException.class, () -> service.setAsDefault("none"));
    }

    @Test
    @DisplayName("setAsDefault clears other defaults and updates")
    void setAsDefaultHappy() {
        Dashboard d = fixture("p1", "personal", "u-1");
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        service.setAsDefault("p1");
        verify(dashboardMapper).clearPersonalDefaultFlag(10L, "u-1");
        assertTrue(d.getIsDefault());
    }

    @Test
    @DisplayName("publish rejects widgets missing config")
    void publishRejectsBadWidgets() throws Exception {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setWidgets(objectMapper.readTree("[{\"id\":\"w1\"}]"));
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        assertThrows(ValidationException.class, () -> service.publish("p1"));
    }

    @Test
    @DisplayName("publish rejects widget missing title")
    void publishRejectsMissingTitle() throws Exception {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setWidgets(objectMapper.readTree("[{\"id\":\"w1\",\"config\":{\"foo\":\"bar\"}}]"));
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        assertThrows(ValidationException.class, () -> service.publish("p1"));
    }

    @Test
    @DisplayName("publish allows empty widgets array")
    void publishEmptyWidgetsAllowed() throws Exception {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setWidgets(objectMapper.readTree("[]"));
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        service.publish("p1");
        assertEquals(StatusConstants.PUBLISHED, d.getStatus());
    }

    @Test
    @DisplayName("publish accepts well-formed widget with title in config")
    void publishHappy() throws Exception {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setWidgets(objectMapper.readTree("[{\"id\":\"w1\",\"config\":{\"title\":\"Hi\"}}]"));
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        service.publish("p1");
        assertEquals(StatusConstants.PUBLISHED, d.getStatus());
        verify(versionHistoryService).recordVersion(eq("dashboard"), eq("p1"), eq("publish"), eq(null));
    }

    @Test
    @DisplayName("publish accepts localized title objects on imported dashboard widgets")
    void publishAcceptsLocalizedWidgetTitles() throws Exception {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setWidgets(objectMapper.readTree("""
                [
                  {
                    "id": "w1",
                    "title": { "zh-CN": "关键指标", "en": "Key Metrics" },
                    "config": {
                      "title": { "zh-CN": "关键指标", "en": "Key Metrics" }
                    }
                  }
                ]
                """));
        when(dashboardMapper.findByPid("p1")).thenReturn(d);

        service.publish("p1");

        assertEquals(StatusConstants.PUBLISHED, d.getStatus());
    }

    @Test
    @DisplayName("unpublish sets status to draft and records version")
    void unpublishHappy() {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setStatus(StatusConstants.PUBLISHED);
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        service.unpublish("p1");
        assertEquals(StatusConstants.DRAFT, d.getStatus());
        verify(versionHistoryService).recordVersion(eq("dashboard"), eq("p1"), eq("unpublish"), eq(null));
    }

    @Test
    @DisplayName("duplicate copies and creates new dashboard with personal scope")
    void duplicate() {
        Dashboard src = fixture("src", "personal", "u-1");
        when(dashboardMapper.findByPid("src")).thenReturn(src);
        when(dashboardMapper.countByCode(any(), any(), any())).thenReturn(0);

        DashboardDTO dto = service.duplicate("src", "Copy");
        assertEquals("Copy", dto.getTitle());
        assertEquals("personal", dto.getScope());
    }

    @Test
    @DisplayName("isCodeUnique true when count == 0")
    void isCodeUniqueTrue() {
        when(dashboardMapper.countByCode(10L, "x", null)).thenReturn(0);
        assertTrue(service.isCodeUnique("x", null));
    }

    @Test
    @DisplayName("mountToMenu rejects non-published dashboard")
    void mountRejectsDraft() {
        Dashboard d = fixture("p1", "global", null);
        d.setStatus(StatusConstants.DRAFT);
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        assertThrows(ValidationException.class, () -> service.mountToMenu("p1", new MountMenuRequest()));
    }

    @Test
    @DisplayName("mountToMenu rejects non-global scope")
    void mountRejectsNonGlobal() {
        Dashboard d = fixture("p1", "personal", "u-1");
        d.setStatus(StatusConstants.PUBLISHED);
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        assertThrows(ValidationException.class, () -> service.mountToMenu("p1", new MountMenuRequest()));
    }

    @Test
    @DisplayName("mountToMenu idempotent when permission already exists")
    void mountIdempotent() {
        Dashboard d = fixture("p1", "global", null);
        d.setStatus(StatusConstants.PUBLISHED);
        d.setCode("d1");
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        when(permissionMapper.findByCode(any())).thenReturn(new Permission());

        service.mountToMenu("p1", new MountMenuRequest());
        verify(permissionMapper, never()).insert(any(Permission.class));
        verify(menuService, never()).createMenu(any(Menu.class));
    }

    @Test
    @DisplayName("mountToMenu fails when parent menu not found")
    void mountParentMissing() {
        Dashboard d = fixture("p1", "global", null);
        d.setStatus(StatusConstants.PUBLISHED);
        d.setCode("d1");
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        when(permissionMapper.findByCode(any())).thenReturn(null);
        when(menuService.getOne(any(LambdaQueryWrapper.class))).thenReturn(null);

        assertThrows(ValidationException.class, () -> service.mountToMenu("p1", new MountMenuRequest()));
    }

    @Test
    @DisplayName("unmountFromMenu noop when not mounted")
    void unmountNotMounted() {
        Dashboard d = fixture("p1", "global", null);
        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        service.unmountFromMenu("p1");
        verify(menuService, never()).deleteMenu(any());
    }

    @Test
    @DisplayName("unmountFromMenu deletes menu and clears extension")
    void unmountClearsExtension() {
        Dashboard d = fixture("p1", "global", null);
        ObjectNode ext = objectMapper.createObjectNode();
        ext.put("menuMounted", true);
        ext.put("menuCode", "menu-x");
        d.setExtension(ext);

        when(dashboardMapper.findByPid("p1")).thenReturn(d);
        Menu m = new Menu();
        m.setId(50L);
        when(menuService.getOne(any(LambdaQueryWrapper.class))).thenReturn(m);
        Permission p = new Permission();
        p.setId(60L);
        when(permissionMapper.findByCode("menu-x")).thenReturn(p);

        service.unmountFromMenu("p1");
        verify(menuService).deleteMenu(50L);
        verify(permissionMapper).deleteById(60L);
        verify(dashboardMapper).updateExtension(eq("p1"), any());
    }

    @Test
    @DisplayName("getOrCreateWorkbench returns existing when present")
    void workbenchExisting() {
        Dashboard wb = fixture("wb", "workbench", "u-1");
        when(dashboardMapper.findWorkbench(10L, "u-1")).thenReturn(wb);
        assertEquals("wb", service.getOrCreateWorkbench().getPid());
        verify(dashboardMapper, never()).insertDashboard(any());
    }

    @Test
    @DisplayName("getOrCreateWorkbench appends published dashboard contributions without persisting the composition")
    void workbenchAppendsDashboardContributions() {
        Dashboard wb = fixture("wb", "workbench", "u-1");
        wb.setLayoutConfig(objectMapper.createObjectNode().put("columns", 12));
        ArrayNode baseWidgets = objectMapper.createArrayNode();
        baseWidgets.add(widget("wb-base", 0, 2));
        wb.setWidgets(baseWidgets);

        Dashboard contribution = fixture("ops", "global", "u-1");
        contribution.setCode("operations_overview");
        contribution.setStatus(StatusConstants.PUBLISHED);
        ArrayNode contributionWidgets = objectMapper.createArrayNode();
        contributionWidgets.add(widget("trend", 0, 3));
        contributionWidgets.add(widget("people", 3, 2));
        contribution.setWidgets(contributionWidgets);

        when(dashboardMapper.findWorkbench(10L, "u-1")).thenReturn(wb);
        when(dashboardMapper.findWorkbenchContributions(10L)).thenReturn(List.of(contribution));

        DashboardDTO result = service.getOrCreateWorkbench();

        assertEquals(3, result.getWidgets().size());
        assertEquals("workbench-contribution-operations_overview-trend",
                result.getWidgets().get(1).path("id").asText());
        assertEquals(2, result.getWidgets().get(1).path("y").asInt());
        assertEquals("workbench-contribution-operations_overview-people",
                result.getWidgets().get(2).path("id").asText());
        assertEquals(5, result.getWidgets().get(2).path("y").asInt());
        assertEquals(1, wb.getWidgets().size(), "stored personal workbench must remain unchanged");
        verify(dashboardMapper, never()).updateDashboard(any());
    }

    @Test
    @DisplayName("getOrCreateWorkbench creates new when missing")
    void workbenchCreated() {
        when(dashboardMapper.findWorkbench(10L, "u-1")).thenReturn(null);
        DashboardDTO dto = service.getOrCreateWorkbench();
        assertEquals("My Workbench", dto.getTitle());
        verify(dashboardMapper).insertDashboard(any(Dashboard.class));
    }

    private ObjectNode widget(String id, int y, int height) {
        ObjectNode widget = objectMapper.createObjectNode();
        widget.put("id", id);
        widget.put("type", "smart-line-chart");
        widget.put("x", 0);
        widget.put("y", y);
        widget.put("w", 12);
        widget.put("h", height);
        widget.set("config", objectMapper.createObjectNode().put("title", id));
        return widget;
    }
}

package com.auraboot.framework.dashboard.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.dashboard.dto.*;
import com.auraboot.framework.dashboard.entity.Dashboard;
import com.auraboot.framework.dashboard.entity.DashboardModule;
import com.auraboot.framework.dashboard.mapper.DashboardMapper;
import com.auraboot.framework.menu.service.ShellReads;
import com.auraboot.framework.dashboard.mapper.DashboardModuleMapper;
import com.auraboot.framework.dashboard.service.DashboardService;
import com.auraboot.framework.exception.ValidationException;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.menu.service.MenuService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.tenant.service.CurrentUserTeamResolver;
import com.auraboot.framework.versioning.service.VersionHistoryService;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import java.time.Instant;
import java.util.List;
import java.util.stream.Collectors;
import com.auraboot.framework.common.constant.StatusConstants;

/**
 * Dashboard Service Implementation
 *
 * @author AuraBoot Team
 * @since 2.3.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DashboardServiceImpl implements DashboardService {

    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog applicationRuntimeDefinitionCatalog;
    @org.springframework.beans.factory.annotation.Value("${aura.application.default-code:}")
    private String defaultApplicationCode;
    @org.springframework.beans.factory.annotation.Value("${aura.application.definition-read.runtime-primary-enabled:false}")
    private boolean applicationRuntimePrimaryEnabled;

    private boolean releaseReadsEnabled() {
        return applicationRuntimePrimaryEnabled && MetaContext.exists()
                && MetaContext.getCurrentTenantId() != null && StringUtils.hasText(defaultApplicationCode);
    }

    private final DashboardMapper dashboardMapper;
    private final DashboardModuleMapper dashboardModuleMapper;
    private final ObjectMapper objectMapper;
    private final VersionHistoryService versionHistoryService;
    private final UserPermissionService userPermissionService;
    private final CurrentUserTeamResolver currentUserTeamResolver;
    private final MenuService menuService;
    private final PermissionMapper permissionMapper;
    private final com.auraboot.framework.behavior.service.AnalyticsArtifactService analyticsArtifacts;

    // Default layout configuration
    private static final String DEFAULT_LAYOUT_CONFIG = """
        {"columns": 12, "rowHeight": 100, "gap": 16, "compactType": "vertical"}
        """;

    @Override
    @Transactional
    public DashboardDTO create(DashboardCreateRequest request) {
        log.info("Creating dashboard: title={}", request.getTitle());

        validateCreateRequest(request);
        if (request.getExtension() != null && request.getExtension().has("analyticsOrigin")) {
            throw new ValidationException(ResponseCode.BadParam, "Analytics origin is managed by the server");
        }
        if (StringUtils.hasText(request.getSourceAnalysisId()) && request.getExtension() != null
                && !request.getExtension().isObject()) {
            throw new ValidationException(ResponseCode.BadParam, "Dashboard extension must be an object");
        }
        String queryHash = StringUtils.hasText(request.getSourceAnalysisId())
                ? analyticsArtifacts.verifyQuery(request.getSourceAnalysisId(), request.getWidgets()) : null;
        if ("team".equals(request.getScope())) {
            validateCurrentUserInTeam(request.getTeamId());
        }

        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();

        // Generate code if not provided
        String code = StringUtils.hasText(request.getCode())
                ? request.getCode()
                : "dashboard_" + UniqueIdGenerator.generate().toLowerCase();

        // Check code uniqueness
        if (!isCodeUnique(code, null)) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Dashboard code already exists: " + code);
        }

        // Default scope to PERSONAL
        String scope = StringUtils.hasText(request.getScope()) ? request.getScope() : "personal";

        Dashboard dashboard = new Dashboard();
        dashboard.setPid(UniqueIdGenerator.generate());
        dashboard.setTenantId(tenantId);
        dashboard.setCode(code);
        dashboard.setTitle(request.getTitle());
        dashboard.setDescription(request.getDescription());
        dashboard.setScope(scope);
        dashboard.setOwnerId(currentUserPid);
        dashboard.setTeamId(request.getTeamId());
        dashboard.setLayoutConfig(getLayoutConfig(request.getLayoutConfig()));
        dashboard.setWidgets(request.getWidgets() != null ? request.getWidgets() : parseJsonArray("[]"));
        dashboard.setStatus(StatusConstants.DRAFT);
        dashboard.setIsDefault(request.getIsDefault() != null ? request.getIsDefault() : false);
        dashboard.setSortOrder(request.getSortOrder() != null ? request.getSortOrder() : 0);
        if (StringUtils.hasText(request.getModulePid())) {
            dashboard.setModuleId(resolveModuleId(tenantId, request.getModulePid()));
        }
        dashboard.setExtension(request.getExtension());
        if (queryHash != null) {
            ObjectNode extension = dashboard.getExtension() != null && dashboard.getExtension().isObject()
                    ? ((ObjectNode) dashboard.getExtension()).deepCopy() : objectMapper.createObjectNode();
            extension.putObject("analyticsOrigin").put("analysisId", request.getSourceAnalysisId())
                    .put("queryHash", queryHash);
            dashboard.setExtension(extension);
        }
        dashboard.setDeletedFlag(false);
        dashboard.setCreatedAt(Instant.now());
        dashboard.setUpdatedAt(Instant.now());
        dashboard.setCreatedBy(currentUserPid);
        dashboard.setUpdatedBy(currentUserPid);

        // If setting as default, clear other defaults first
        if (Boolean.TRUE.equals(dashboard.getIsDefault()) && "personal".equals(scope)) {
            dashboardMapper.clearPersonalDefaultFlag(tenantId, currentUserPid);
        }

        dashboardMapper.insertDashboard(dashboard);

        // Record initial version
        versionHistoryService.recordVersion("dashboard", dashboard.getPid(), "create", null);

        if (queryHash != null) {
            analyticsArtifacts.dashboardSaved(request.getSourceAnalysisId(), dashboard.getPid(), queryHash);
        }
        log.info("Dashboard created: pid={}", dashboard.getPid());
        return toDTO(dashboard);
    }

    @Override
    public DashboardDTO findByPid(String pid) {
        Dashboard dashboard = dashboardMapper.findByPid(pid);
        if (dashboard == null) {
            return null;
        }

        validateReadAccess(dashboard);
        return toDTO(dashboard);
    }

    @Override
    public DashboardDTO findByCode(String code) {
        Long tenantId = MetaContext.getCurrentTenantId();
        if (releaseReadsEnabled()) {
            var bound = applicationRuntimeDefinitionCatalog.dashboards(tenantId, defaultApplicationCode.trim());
            if (bound.isPresent()) {
                var match = bound.get().stream().filter(dashboard -> code.equals(dashboard.getCode())).findFirst();
                if (match.isPresent()) {
                    if (!StatusConstants.PUBLISHED.equals(match.get().getStatus())) {
                        throw new ValidationException(ResponseCode.NOT_FOUND, "Release dashboard is not published: " + code);
                    }
                    validateReadAccess(match.get());
                    return toDTO(match.get());
                }
            }
        }
        Dashboard dashboard = dashboardMapper.findByCode(tenantId, code);
        if (dashboard == null) {
            return null;
        }

        validateReadAccess(dashboard);
        return toDTO(dashboard);
    }

    @Override
    @Transactional
    public DashboardDTO update(String pid, DashboardUpdateRequest request) {
        log.info("Updating dashboard: pid={}", pid);
        // Serialize reads with writes until both the dashboard and history commit.
        Dashboard dashboard = dashboardMapper.lockForUpdate(pid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + pid);
        }

        validateWriteAccess(dashboard);

        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();

        if (StringUtils.hasText(request.getTitle())) {
            dashboard.setTitle(request.getTitle());
        }
        if (request.getDescription() != null) {
            dashboard.setDescription(request.getDescription());
        }
        if (request.getScope() != null) {
            dashboard.setScope(request.getScope());
        }
        if (request.getTeamId() != null) {
            dashboard.setTeamId(request.getTeamId());
        }
        if (request.getLayoutConfig() != null) {
            dashboard.setLayoutConfig(checkedLayout(dashboard.getLayoutConfig(), request.getLayoutConfig()));
        }
        if (request.getWidgets() != null) {
            dashboard.setWidgets(request.getWidgets());
        }
        if (request.getIsDefault() != null) {
            // If setting as default, clear other defaults first
            if (Boolean.TRUE.equals(request.getIsDefault()) && dashboard.isPersonal()) {
                dashboardMapper.clearPersonalDefaultFlag(tenantId, currentUserPid);
            }
            dashboard.setIsDefault(request.getIsDefault());
        }
        if (request.getSortOrder() != null) {
            dashboard.setSortOrder(request.getSortOrder());
        }
        if (request.getModulePid() != null) {
            dashboard.setModuleId(resolveModuleId(tenantId, request.getModulePid()));
        }
        if (request.getExtension() != null) {
            JsonNode origin = dashboard.getExtension() == null ? null : dashboard.getExtension().get("analyticsOrigin");
            JsonNode incoming = request.getExtension().get("analyticsOrigin");
            if (incoming != null && !incoming.equals(origin)) {
                throw new ValidationException(ResponseCode.BadParam, "Analytics origin cannot be changed");
            }
            if (origin != null) {
                if (!request.getExtension().isObject()) {
                    throw new ValidationException(ResponseCode.BadParam, "Dashboard extension must be an object");
                }
                ObjectNode extension = ((ObjectNode) request.getExtension()).deepCopy();
                extension.set("analyticsOrigin", origin);
                dashboard.setExtension(extension);
            } else {
                dashboard.setExtension(request.getExtension());
            }
        }
        if (dashboard.isTeam()) {
            validateCurrentUserInTeam(dashboard.getTeamId());
        }

        dashboard.setUpdatedAt(Instant.now());
        dashboard.setUpdatedBy(currentUserPid);

        dashboardMapper.updateDashboard(dashboard);

        // Record update version
        versionHistoryService.recordVersion("dashboard", pid, "update", null);

        log.info("Dashboard updated: pid={}", pid);
        return toDTO(dashboard);
    }

    @Override
    @Transactional
    public void delete(String pid) {
        log.info("Deleting dashboard: pid={}", pid);

        Dashboard dashboard = dashboardMapper.findByPid(pid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + pid);
        }

        validateWriteAccess(dashboard);

        dashboardMapper.deleteById(dashboard.getId());

        log.info("Dashboard deleted: pid={}", pid);
    }

    @Override
    public List<DashboardDTO> getAccessibleDashboards(DashboardQueryRequest request) {
        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();
        List<String> teamIds = getCurrentUserTeamIds();

        List<Dashboard> dashboards = dashboardMapper.findAccessibleDashboards(
                tenantId, currentUserPid, teamIds, request.getStatus(), request.getTitle(), request.getScope());

        return dashboards.stream()
                .filter(this::reportScreenVisible)
                .map(this::toDTO)
                .collect(Collectors.toList());
    }

    @Override
    public List<DashboardDTO> getPersonalDashboards() {
        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();

        List<Dashboard> dashboards = dashboardMapper.findPersonalDashboards(tenantId, currentUserPid);

        return dashboards.stream()
                .filter(this::reportScreenVisible)
                .map(this::toDTO)
                .collect(Collectors.toList());
    }

    @Override
    public List<DashboardDTO> getGlobalDashboards() {
        Long tenantId = MetaContext.getCurrentTenantId();

        List<Dashboard> dashboards = dashboardMapper.findGlobalDashboards(tenantId);

        return dashboards.stream()
                .filter(this::reportScreenVisible)
                .map(this::toDTO)
                .collect(Collectors.toList());
    }

    @Override
    public DashboardDTO getDefaultDashboard() {
        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();
        List<String> teamIds = getCurrentUserTeamIds();

        Dashboard defaultDashboard = dashboardMapper.findDefaultDashboard(tenantId, currentUserPid, teamIds);

        return defaultDashboard != null && reportScreenVisible(defaultDashboard) ? toDTO(defaultDashboard) : null;
    }

    @Override
    public DashboardDTO setAsDefault(String pid) {
        log.info("Setting dashboard as default: pid={}", pid);

        Dashboard dashboard = dashboardMapper.findByPid(pid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + pid);
        }

        validateWriteAccess(dashboard);

        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();

        // Clear other defaults for personal dashboards
        if (dashboard.isPersonal()) {
            dashboardMapper.clearPersonalDefaultFlag(tenantId, currentUserPid);
        }

        dashboard.setIsDefault(true);
        dashboard.setUpdatedAt(Instant.now());
        dashboard.setUpdatedBy(currentUserPid);

        dashboardMapper.updateDashboard(dashboard);

        log.info("Dashboard set as default: pid={}", pid);
        return toDTO(dashboard);
    }

    @Override
    @Transactional
    public DashboardDTO publish(String pid) {
        log.info("Publishing dashboard: pid={}", pid);

        Dashboard dashboard = dashboardMapper.findByPid(pid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + pid);
        }

        validateWriteAccess(dashboard);
        validateWidgetsForPublish(dashboard);

        String currentUserPid = MetaContext.getCurrentUserPid();

        dashboard.setStatus(StatusConstants.PUBLISHED);
        dashboard.setUpdatedAt(Instant.now());
        dashboard.setUpdatedBy(currentUserPid);

        dashboardMapper.updateDashboard(dashboard);

        // Record publish version
        versionHistoryService.recordVersion("dashboard", pid, "publish", null);

        log.info("Dashboard published: pid={}", pid);
        return toDTO(dashboard);
    }

    @Override
    @Transactional
    public DashboardDTO unpublish(String pid) {
        log.info("Unpublishing dashboard: pid={}", pid);

        Dashboard dashboard = dashboardMapper.findByPid(pid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + pid);
        }

        validateWriteAccess(dashboard);

        // Auto-unmount from menu if currently mounted
        JsonNode ext = dashboard.getExtension();
        if (ext != null && ext.has("menuMounted") && ext.get("menuMounted").asBoolean()) {
            log.info("Auto-unmounting dashboard from menu before unpublish: pid={}", pid);
            unmountFromMenu(dashboard);
            // Re-fetch dashboard since extension was modified
            dashboard = dashboardMapper.findByPid(pid);
        }

        String currentUserPid = MetaContext.getCurrentUserPid();

        dashboard.setStatus(StatusConstants.DRAFT);
        dashboard.setUpdatedAt(Instant.now());
        dashboard.setUpdatedBy(currentUserPid);

        dashboardMapper.updateDashboard(dashboard);

        // Record unpublish version
        versionHistoryService.recordVersion("dashboard", pid, "unpublish", null);

        log.info("Dashboard unpublished: pid={}", pid);
        return toDTO(dashboard);
    }

    @Override
    public DashboardDTO duplicate(String pid, String newTitle) {
        log.info("Duplicating dashboard: pid={}, newTitle={}", pid, newTitle);

        Dashboard sourceDashboard = dashboardMapper.findByPid(pid);
        if (sourceDashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + pid);
        }

        validateReadAccess(sourceDashboard);

        // Create request for duplication
        DashboardCreateRequest request = new DashboardCreateRequest();
        request.setTitle(newTitle);
        request.setDescription(sourceDashboard.getDescription());
        request.setScope("personal"); // Duplicates are always personal
        request.setLayoutConfig(visibleConfig(sourceDashboard, sourceDashboard.getLayoutConfig()));
        request.setWidgets(visibleConfig(sourceDashboard, sourceDashboard.getWidgets()));
        request.setIsDefault(false);
        request.setSortOrder(sourceDashboard.getSortOrder());
        JsonNode sourceExtension = sourceDashboard.getExtension();
        if (sourceExtension != null && sourceExtension.isObject()) {
            ObjectNode copied = ((ObjectNode) sourceExtension).deepCopy();
            copied.remove("analyticsOrigin");
            request.setExtension(copied);
        } else {
            request.setExtension(sourceExtension);
        }

        return create(request);
    }

    @Override
    public boolean isCodeUnique(String code, String excludePid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        int count = dashboardMapper.countByCode(tenantId, code, excludePid);
        return count == 0;
    }

    // ==================== Mount/Unmount Menu Operations ====================

    @Override
    @Transactional
    public void mountToMenu(String dashboardPid, MountMenuRequest request) {
        log.info("Mounting dashboard to menu: pid={}, parentCode={}", dashboardPid, request.getParentCode());

        Dashboard dashboard = dashboardMapper.findByPid(dashboardPid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + dashboardPid);
        }

        // Validate: must be PUBLISHED + GLOBAL + not already mounted
        if (!StatusConstants.PUBLISHED.equals(dashboard.getStatus())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Dashboard must be published before mounting to menu");
        }
        if (!"global".equals(dashboard.getScope())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Only GLOBAL dashboards can be mounted to menu");
        }

        JsonNode ext = dashboard.getExtension();
        if (ext != null && ext.has("menuMounted") && ext.get("menuMounted").asBoolean()) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Dashboard is already mounted to menu");
        }

        Long tenantId = MetaContext.getCurrentTenantId();
        Long currentUserId = MetaContext.getCurrentUserId();

        // Generate menu code and path
        String menuCode = "dashboard_view_" + dashboard.getCode().toUpperCase().replace("-", "_");
        String menuPath = "/dashboards/view/" + dashboard.getCode();

        // Idempotency: check if menu/permission already exist
        Permission existingPerm = permissionMapper.findByCode(menuCode);
        if (existingPerm != null) {
            log.info("Permission already exists for menu code {}, skipping mount", menuCode);
            return;
        }

        // Create Permission record
        Permission permission = new Permission();
        permission.setPid(UniqueIdGenerator.generate());
        permission.setTenantId(tenantId);
        permission.setCode(menuCode);
        permission.setName("View Dashboard: " + dashboard.getTitle());
        permission.setDescription("Auto-generated permission for dashboard menu: " + dashboard.getCode());
        permission.setResourceType("menu");
        permission.setResourceCode(menuPath);
        permission.setAction("view");
        permission.setSource("generated");
        permission.setSourceRef("dashboard:" + dashboardPid);
        permission.setStatus(StatusConstants.ACTIVE);
        permission.setDeletedFlag(false);
        permission.setCreatedAt(Instant.now());
        permission.setUpdatedAt(Instant.now());
        permission.setCreatedBy(currentUserId);
        permission.setUpdatedBy(currentUserId);

        permissionMapper.insert(permission);

        // Find parent menu by code
        String parentCode = StringUtils.hasText(request.getParentCode())
                ? request.getParentCode()
                : "dashboard_management";
        Menu parentMenu = menuService.getOne(
                new LambdaQueryWrapper<Menu>()
                        .eq(Menu::getCode, parentCode)
                        .eq(Menu::getDeletedFlag, false));
        if (parentMenu == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND,
                    "Parent menu not found: " + parentCode);
        }

        // Create Menu record
        Menu menu = new Menu();
        menu.setTenantId(tenantId);
        menu.setPid(UniqueIdGenerator.generate());
        menu.setCode(menuCode);
        menu.setName(dashboard.getTitle());
        menu.setPath(menuPath);
        menu.setIcon(request.getIcon() != null ? request.getIcon() : "bar-chart");
        menu.setType(1); // Menu type (leaf node)
        menu.setPermissionCode(menuCode);
        menu.setParentId(parentMenu.getId());
        menu.setOrderNo(request.getOrderNo() != null ? request.getOrderNo() : 50);
        menu.setVisible(true);
        menu.setCreatedBy(currentUserId);

        menuService.createMenu(menu);

        // Update dashboard extension with mount info
        ObjectNode newExt = ext != null ? ((ObjectNode) ext.deepCopy()) : objectMapper.createObjectNode();
        newExt.put("menuMounted", true);
        newExt.put("menuCode", menuCode);
        dashboardMapper.updateExtension(dashboardPid, newExt);

        log.info("Dashboard mounted to menu: pid={}, menuCode={}", dashboardPid, menuCode);
    }

    @Override
    @Transactional
    public void unmountFromMenu(String dashboardPid) {
        log.info("Unmounting dashboard from menu: pid={}", dashboardPid);

        Dashboard dashboard = dashboardMapper.findByPid(dashboardPid);
        if (dashboard == null) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found: " + dashboardPid);
        }
        unmountFromMenu(dashboard);
    }

    private void unmountFromMenu(Dashboard dashboard) {
        String dashboardPid = dashboard.getPid();
        JsonNode ext = dashboard.getExtension();
        if (ext == null || !ext.has("menuCode")) {
            log.warn("Dashboard is not mounted to menu: pid={}", dashboardPid);
            return;
        }

        String menuCode = ext.get("menuCode").asText();
        Long tenantId = MetaContext.getCurrentTenantId();

        // Find and delete menu by code
        Menu existingMenu = menuService.getOne(
                new LambdaQueryWrapper<Menu>()
                        .eq(Menu::getCode, menuCode)
                        .eq(Menu::getDeletedFlag, false));
        if (existingMenu != null) {
            menuService.deleteMenu(existingMenu.getId());
            log.info("Deleted menu: code={}, id={}", menuCode, existingMenu.getId());
        }

        // Find and delete permission by code (uses @TableLogic soft delete)
        Permission existingPermission = permissionMapper.findByCode(menuCode);
        if (existingPermission != null) {
            permissionMapper.deleteById(existingPermission.getId());
            log.info("Deleted permission: code={}, id={}", menuCode, existingPermission.getId());
        }

        // Clear menuMounted/menuCode from extension
        ObjectNode newExt = ext != null ? ((ObjectNode) ext.deepCopy()) : objectMapper.createObjectNode();
        newExt.remove("menuMounted");
        newExt.remove("menuCode");
        dashboardMapper.updateExtension(dashboardPid, newExt);

        log.info("Dashboard unmounted from menu: pid={}", dashboardPid);
    }

    // ==================== Workbench ====================

    private static final String WORKBENCH_SCOPE = "workbench";
    private static final String WORKBENCH_CONTRIBUTION_ID_PREFIX = "workbench-contribution-";

    @Override
    public DashboardDTO existingHomeWorkbench() {
        if (releaseReadsEnabled()) return null;
        var tenant = MetaContext.getCurrentTenantId();
        var user = MetaContext.getCurrentUserPid();
        if (tenant == null || !StringUtils.hasText(user)) return null;
        // Store the mapper inputs only. Rehydrate private JSON trees before applying
        // visibility, template upgrades and plugin composition on every request.
        byte[] bytes = ShellReads.home(tenant, MetaContext.getCurrentUserId(), ShellReads.HomeInput.LAYOUT, () -> {
            var rows = dashboardMapper.findWorkbenchSources(tenant, user);
            if (rows.stream().noneMatch(row -> WORKBENCH_SCOPE.equals(row.getScope()))) return null;
            try {
                return objectMapper.writeValueAsBytes(rows);
            } catch (com.fasterxml.jackson.core.JsonProcessingException ex) {
                return null;
            }
        });
        if (bytes == null) return null;
        Dashboard[] sources;
        try {
            sources = objectMapper.readValue(bytes, Dashboard[].class);
        } catch (java.io.IOException ex) {
            return null;
        }
        var existing = java.util.Arrays.stream(sources)
                .filter(row -> WORKBENCH_SCOPE.equals(row.getScope()) && user.equals(row.getOwnerId()))
                .findFirst().orElse(null);
        if (existing == null) return null;
        return projectWorkbench(existing, java.util.Arrays.stream(sources)
                .filter(row -> "global".equals(row.getScope())).toList());
    }

    private DashboardDTO projectWorkbench(Dashboard existing, List<Dashboard> contributions) {
        DashboardDTO workbench = toDTO(existing);
        WorkbenchTemplateProvider.upgradeOverlappingDefaultLayout(objectMapper, workbench.getWidgets());
        return composeWorkbenchContributions(workbench, contributions);
    }

    @Override
    @Transactional
    public DashboardDTO getOrCreateWorkbench() {
        String currentUserPid = MetaContext.getCurrentUserPid();
        Long tenantId = MetaContext.getCurrentTenantId();

        Dashboard existing;
        List<Dashboard> contributions;
        if (releaseReadsEnabled()) {
            existing = dashboardMapper.findWorkbench(tenantId, currentUserPid);
            contributions = workbenchContributions(tenantId);
        } else {
            var sources = dashboardMapper.findWorkbenchSources(tenantId, currentUserPid);
            existing = sources.stream().filter(row -> WORKBENCH_SCOPE.equals(row.getScope()))
                    .findFirst().orElse(null);
            contributions = sources.stream().filter(row -> "global".equals(row.getScope())).toList();
        }
        if (existing != null) return projectWorkbench(existing, contributions);

        // Create from template
        log.info("Creating default workbench for user: {}", currentUserPid);

        Dashboard workbench = new Dashboard();
        workbench.setPid(UniqueIdGenerator.generate());
        workbench.setTenantId(tenantId);
        workbench.setCode("user_workbench_" + currentUserPid);
        workbench.setTitle("My Workbench");
        workbench.setDescription("Personal workbench");
        workbench.setScope(WORKBENCH_SCOPE);
        workbench.setOwnerId(currentUserPid);
        workbench.setLayoutConfig(WorkbenchTemplateProvider.getDefaultLayoutConfig(objectMapper));
        boolean hasContributions = contributions != null && !contributions.isEmpty();
        workbench.setWidgets(hasContributions
                ? objectMapper.createArrayNode()
                : WorkbenchTemplateProvider.getDefaultWidgets(objectMapper));
        workbench.setStatus(StatusConstants.PUBLISHED);
        workbench.setIsDefault(false);
        workbench.setSortOrder(0);
        workbench.setDeletedFlag(false);
        workbench.setCreatedAt(Instant.now());
        workbench.setUpdatedAt(Instant.now());
        workbench.setCreatedBy(currentUserPid);
        workbench.setUpdatedBy(currentUserPid);

        dashboardMapper.insertDashboard(workbench);

        log.info("Workbench created: pid={}", workbench.getPid());
        return composeWorkbenchContributions(toDTO(workbench), contributions);
    }

    private List<Dashboard> workbenchContributions(Long tenantId) {
        if (releaseReadsEnabled()) {
            var bound = applicationRuntimeDefinitionCatalog.dashboards(tenantId, defaultApplicationCode.trim());
            if (bound.isPresent()) {
                return bound.get().stream().filter(dashboard -> StatusConstants.PUBLISHED.equals(dashboard.getStatus())
                        && dashboard.getExtension().path("workbenchContribution").path("enabled").asBoolean(false)).toList();
            }
        }
        return dashboardMapper.findWorkbenchContributions(tenantId);
    }

    private DashboardDTO composeWorkbenchContributions(
            DashboardDTO workbench,
            List<Dashboard> contributions) {
        if (contributions == null || contributions.isEmpty()) {
            return workbench;
        }

        ArrayNode composedWidgets = objectMapper.createArrayNode();
        JsonNode personalWidgets = workbench.getWidgets();
        if (personalWidgets != null && personalWidgets.isArray()) {
            personalWidgets.forEach(widget -> composedWidgets.add(widget.deepCopy()));
        }

        int nextRow = maxWidgetBottom(composedWidgets);
        for (Dashboard contribution : contributions) {
            JsonNode widgets = contribution.getWidgets();
            if (widgets == null || !widgets.isArray() || widgets.isEmpty()
                    || !StringUtils.hasText(contribution.getCode())) {
                continue;
            }

            int contributionOffset = nextRow;
            for (JsonNode widget : widgets) {
                if (!widget.isObject()) {
                    continue;
                }
                ObjectNode composedWidget = widget.deepCopy();
                String sourceWidgetId = composedWidget.path("id").asText("widget");
                composedWidget.put("id", WORKBENCH_CONTRIBUTION_ID_PREFIX
                        + contribution.getCode() + "-" + sourceWidgetId);
                composedWidget.put("y", contributionOffset + Math.max(0, composedWidget.path("y").asInt(0)));
                composedWidgets.add(composedWidget);
            }
            nextRow = maxWidgetBottom(composedWidgets);
        }

        workbench.setWidgets(composedWidgets);
        return workbench;
    }

    private int maxWidgetBottom(ArrayNode widgets) {
        int maxBottom = 0;
        for (JsonNode widget : widgets) {
            int y = Math.max(0, widget.path("y").asInt(0));
            int height = Math.max(1, widget.path("h").asInt(1));
            maxBottom = Math.max(maxBottom, y + height);
        }
        return maxBottom;
    }

    // ==================== Private Helper Methods ====================

    /**
     * Validate widgets before publishing.
     * Rejects dashboards with no widgets or widgets missing config.
     */
    private void validateWidgetsForPublish(Dashboard dashboard) {
        JsonNode widgets = dashboard.getWidgets();
        // Allow publishing dashboards with no widgets (empty dashboard is valid for staging/placeholder use)
        if (widgets == null || !widgets.isArray() || widgets.isEmpty()) {
            return;
        }

        for (int i = 0; i < widgets.size(); i++) {
            JsonNode widget = widgets.get(i);
            JsonNode config = widget.get("config");
            if (config == null || config.isEmpty()) {
                String widgetId = resolveWidgetId(widget, i);
                throw new ValidationException(ResponseCode.CommonValidationFailed,
                        "Widget '" + widgetId + "' has no configuration. Configure the widget before publishing.");
            }

            // Title can be on the widget top-level or inside config
            boolean hasTitle = hasNonBlankField(widget, "title") || hasNonBlankField(config, "title");
            if (!hasTitle) {
                String widgetId = resolveWidgetId(widget, i);
                throw new ValidationException(ResponseCode.CommonValidationFailed,
                        "Widget '" + widgetId + "' has no title. Set a title before publishing.");
            }
        }
    }

    private static String resolveWidgetId(JsonNode widget, int index) {
        if (widget.has("id") && StringUtils.hasText(widget.get("id").asText())) {
            return widget.get("id").asText();
        }
        if (widget.has("i") && StringUtils.hasText(widget.get("i").asText())) {
            return widget.get("i").asText();
        }
        return "index=" + index;
    }

    private static boolean hasNonBlankField(JsonNode node, String field) {
        return node != null && node.has(field) && hasNonBlankText(node.get(field));
    }

    private static boolean hasNonBlankText(JsonNode node) {
        if (node == null || node.isNull()) {
            return false;
        }
        if (node.isTextual() || node.isNumber() || node.isBoolean()) {
            return StringUtils.hasText(node.asText());
        }
        if (node.isObject() || node.isArray()) {
            for (JsonNode child : node) {
                if (hasNonBlankText(child)) {
                    return true;
                }
            }
        }
        return false;
    }

    private void validateCreateRequest(DashboardCreateRequest request) {
        if (!StringUtils.hasText(request.getTitle())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "Dashboard title is required");
        }
        if ("team".equals(request.getScope()) && !StringUtils.hasText(request.getTeamId())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Team ID is required for TEAM scope dashboards");
        }
    }

    @Override
    public void checkVersionReadAccess(String pid) {
        validateReadAccess(requireVersionDashboard(pid));
    }

    @Override
    public void checkVersionWriteAccess(String pid) {
        validateWriteAccess(requireVersionDashboard(pid));
    }

    private Dashboard requireVersionDashboard(String pid) {
        Dashboard dashboard = dashboardMapper.findByPid(pid);
        if (dashboard == null || !java.util.Objects.equals(
                MetaContext.getCurrentTenantId(), dashboard.getTenantId())) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Dashboard not found");
        }
        if (!dashboard.isPersonal() && !dashboard.isTeam() && !dashboard.isGlobal()) {
            throw new ValidationException(ResponseCode.FORBIDDEN, "Invalid dashboard scope");
        }
        return dashboard;
    }

    static JsonNode checkedLayout(JsonNode current, JsonNode incoming) {
        JsonNode previous = current == null ? null : current.get("screen");
        JsonNode next = incoming.get("screen");
        if (previous == null && next == null) {
            return incoming;
        }
        if (!(next instanceof ObjectNode screen)
                || (previous != null && !previous.path("revision").equals(screen.path("revision")))
                || (previous == null && screen.has("revision"))) {
            throw new ValidationException(ResponseCode.CommonValidationFailed, "SCREEN_REVISION_CONFLICT");
        }
        checkReleases(previous, screen);
        if (next.equals(previous)) {
            return incoming;
        }
        ObjectNode result = ((ObjectNode) incoming).deepCopy();
        ((ObjectNode) result.get("screen")).put("revision", java.util.UUID.randomUUID().toString());
        return result;
    }

    // Released content is append-only. Retirement can be reversed without reusing a version number.
    private static void checkReleases(JsonNode previous, ObjectNode screen) {
        JsonNode before = previous == null ? null : previous.get("assets");
        JsonNode after = screen.get("assets");
        if (before == null && after == null) {
            return;
        }
        if (after == null || !after.isArray() || after.size() > 48 || (before != null && after.size() < before.size())) {
            throw new ValidationException(ResponseCode.BadParam, "INVALID_SCREEN_RELEASES");
        }
        var versions = new java.util.HashMap<String, Integer>();
        for (int i = 0; i < after.size(); i++) {
            JsonNode asset = after.get(i);
            String id = asset.path("id").asText("");
            if (!(asset instanceof ObjectNode node) || id.isBlank()
                    || !id.equals(asset.path("widget").path("id").asText())
                    || !asset.path("version").isIntegralNumber()
                    || asset.path("version").asLong() != versions.merge(id, 1, Integer::sum)
                    || !asset.path("retired").isBoolean()) {
                throw new ValidationException(ResponseCode.BadParam, "INVALID_SCREEN_RELEASE");
            }
            if (before != null && i < before.size()) {
                ObjectNode original = node.deepCopy();
                original.set("retired", before.get(i).path("retired"));
                if (!original.equals(before.get(i))) {
                    throw new ValidationException(ResponseCode.BadParam, "IMMUTABLE_SCREEN_RELEASE");
                }
            }
        }
    }

    // Published report tiles contain references only. Embedded exploration plans, including
    // those nested in screen component versions, are designer inputs and stay private.
    private JsonNode visibleConfig(Dashboard board, JsonNode config) {
        if (config == null || config.findValue("exploration") == null) return config;
        Long user = MetaContext.getCurrentUserId();
        if (user != null && userPermissionService.hasPermission(user, MetaPermission.REPORT_DEFINITION_MANAGE)) {
            return config;
        }
        // Only a personal board owner may reopen their own private exploration.
        if (user != null && "personal".equals(board.getScope()) && board.getOwnerId() != null
                && board.getOwnerId().equals(MetaContext.getCurrentUserPid())
                && userPermissionService.hasPermission(user, MetaPermission.REPORT_ANALYSIS_EXPLORE)) {
            return config;
        }
        JsonNode copy = config.deepCopy();
        stripPlans(copy);
        return copy;
    }

    private static void stripPlans(JsonNode node) {
        if (node instanceof ObjectNode object) object.remove("exploration");
        node.forEach(DashboardServiceImpl::stripPlans);
    }

    private boolean reportScreenVisible(Dashboard board) {
        if (board.isPersonal() || StatusConstants.PUBLISHED.equals(board.getStatus())
                || board.getLayoutConfig() == null
                || board.getLayoutConfig().path("screen").findValuesAsText("source").stream().noneMatch("report"::equals)) {
            return true;
        }
        String pid = MetaContext.getCurrentUserPid();
        if (pid != null && pid.equals(board.getCreatedBy())) return true;
        Long user = MetaContext.getCurrentUserId();
        return user != null && (userPermissionService.hasPermission(user, MetaPermission.DASHBOARD_MANAGE)
                || (board.isTeam() && userPermissionService.hasPermission(user, MetaPermission.DASHBOARD_TEAM_MANAGE)));
    }

    private void validateReadAccess(Dashboard dashboard) {
        if (!reportScreenVisible(dashboard)) {
            throw new ValidationException(ResponseCode.NOT_FOUND, "Report screen is not published");
        }
        String currentUserPid = MetaContext.getCurrentUserPid();

        if (dashboard.isGlobal()) {
            return; // Global dashboards are accessible to all
        }

        if (dashboard.isPersonal()) {
            if (!currentUserPid.equals(dashboard.getOwnerId())) {
                throw new ValidationException(ResponseCode.FORBIDDEN,
                        "You don't have access to this dashboard");
            }
            return;
        }

        if (dashboard.isTeam()) {
            if (currentUserPid.equals(dashboard.getCreatedBy())) {
                return;
            }
            List<String> teamIds = getCurrentUserTeamIds();
            if (!teamIds.contains(dashboard.getTeamId())) {
                throw new ValidationException(ResponseCode.FORBIDDEN,
                        "You don't have access to this team dashboard");
            }
        }
    }

    private void validateWriteAccess(Dashboard dashboard) {
        String currentUserPid = MetaContext.getCurrentUserPid();

        // Only owner can modify personal dashboards
        if (dashboard.isPersonal()) {
            if (!currentUserPid.equals(dashboard.getOwnerId())) {
                throw new ValidationException(ResponseCode.FORBIDDEN,
                        "You can only modify your own dashboards");
            }
            return;
        }

        // For team and global dashboards, require additional permissions
        if (dashboard.isTeam()) {
            if (currentUserPid.equals(dashboard.getCreatedBy())) {
                return;
            }
            Long currentUserId = MetaContext.getCurrentUserId();
            boolean hasTeamManagePermission = currentUserId != null
                    && (userPermissionService.hasPermission(currentUserId, MetaPermission.DASHBOARD_TEAM_MANAGE)
                    || userPermissionService.hasPermission(currentUserId, MetaPermission.DASHBOARD_MANAGE));
            if (!hasTeamManagePermission) {
                throw new ValidationException(ResponseCode.FORBIDDEN,
                        "You don't have permission to modify this team dashboard");
            }
            return;
        }

        if (dashboard.isGlobal()) {
            // The audited deployment operation upgrades only server-declared plugin definitions.
            // It must not require changing the school's memberships or impersonating its creator.
            if (MetaContext.isPlatformPluginUpgrade()
                    && java.util.Objects.equals(dashboard.getTenantId(), MetaContext.getCurrentTenantId())) {
                return;
            }
            if (currentUserPid.equals(dashboard.getCreatedBy())) {
                return; // Creator can always modify
            }
            // Allow users with DASHBOARD_MANAGE permission to modify any global dashboard
            Long currentUserId = MetaContext.getCurrentUserId();
            boolean hasManagePermission = currentUserId != null
                    && userPermissionService.hasPermission(currentUserId, MetaPermission.DASHBOARD_MANAGE);
            if (!hasManagePermission) {
                throw new ValidationException(ResponseCode.FORBIDDEN,
                        "You don't have permission to modify this global dashboard");
            }
        }
    }

    private void validateCurrentUserInTeam(String teamId) {
        if (!StringUtils.hasText(teamId)) {
            return;
        }
        List<String> teamIds = getCurrentUserTeamIds();
        if (!teamIds.contains(teamId)) {
            throw new ValidationException(ResponseCode.FORBIDDEN,
                    "You are not a member of team: " + teamId);
        }
    }

    private List<String> getCurrentUserTeamIds() {
        return currentUserTeamResolver.resolveCurrentUserTeamIds();
    }

    private JsonNode getLayoutConfig(JsonNode providedConfig) {
        if (providedConfig != null) {
            return providedConfig;
        }
        try {
            return objectMapper.readTree(DEFAULT_LAYOUT_CONFIG);
        } catch (Exception e) {
            log.error("Failed to parse default layout config", e);
            return null;
        }
    }

    private JsonNode parseJsonArray(String json) {
        try {
            return objectMapper.readTree(json);
        } catch (Exception e) {
            log.error("Failed to parse JSON array", e);
            return null;
        }
    }

    private Long resolveModuleId(Long tenantId, String modulePid) {
        DashboardModule module = dashboardModuleMapper.findByPid(modulePid);
        if (module == null || !tenantId.equals(module.getTenantId())) {
            throw new ValidationException(ResponseCode.CommonValidationFailed,
                    "Dashboard folder not found: " + modulePid);
        }
        return module.getId();
    }

    private String resolveModulePid(Long moduleId) {
        if (moduleId == null) {
            return null;
        }
        DashboardModule module = dashboardModuleMapper.selectById(moduleId);
        return module != null ? module.getPid() : null;
    }

    private DashboardDTO toDTO(Dashboard entity) {
        if (entity == null) {
            return null;
        }

        DashboardDTO dto = DashboardDTO.builder()
                .id(entity.getId())
                .pid(entity.getPid())
                .tenantId(entity.getTenantId())
                .code(entity.getCode())
                .title(entity.getTitle())
                .description(entity.getDescription())
                .scope(entity.getScope())
                .ownerId(entity.getOwnerId())
                .teamId(entity.getTeamId())
                .layoutConfig(visibleConfig(entity, entity.getLayoutConfig()))
                .widgets(visibleConfig(entity, entity.getWidgets()))
                .status(entity.getStatus())
                .isDefault(entity.getIsDefault())
                .sortOrder(entity.getSortOrder())
                .modulePid(resolveModulePid(entity.getModuleId()))
                .extension(entity.getExtension())
                .createdAt(entity.getCreatedAt())
                .updatedAt(entity.getUpdatedAt())
                .createdBy(entity.getCreatedBy())
                .updatedBy(entity.getUpdatedBy())
                .build();

        // Extract menuMounted and menuCode from extension JSONB
        if (entity.getExtension() != null) {
            JsonNode menuMountedNode = entity.getExtension().get("menuMounted");
            if (menuMountedNode != null && menuMountedNode.isBoolean()) {
                dto.setMenuMounted(menuMountedNode.asBoolean());
            }
            JsonNode menuCodeNode = entity.getExtension().get("menuCode");
            if (menuCodeNode != null && menuCodeNode.isTextual()) {
                dto.setMenuCode(menuCodeNode.asText());
            }
        }
        if (dto.getMenuMounted() == null) {
            dto.setMenuMounted(false);
        }

        return dto;
    }
}

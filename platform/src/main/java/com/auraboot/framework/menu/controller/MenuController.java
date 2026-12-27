package com.auraboot.framework.menu.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.application.annotation.CurrentUserId;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.tenant.service.UserSpaceService;
import com.auraboot.framework.tenant.dto.UserSpaceDTO;
import com.auraboot.framework.i18n.service.I18nService;
import com.auraboot.framework.inbox.service.InboxService;
import com.auraboot.framework.inbox.dto.InboxItemResponse;
import com.auraboot.framework.dashboard.service.DashboardService;
import com.auraboot.framework.dashboard.service.WorkbenchStatsService;
import com.auraboot.framework.dashboard.dto.DashboardDTO;
import com.auraboot.framework.dashboard.dto.WorkbenchStatsDTO;
import com.auraboot.framework.engagement.service.UserEngagementService;
import com.auraboot.framework.engagement.dto.UserEngagementDTO;
import com.auraboot.framework.menu.service.MenuService;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.*;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 菜单控制器
 * 提供菜单相关的API接口
 */
@Controller
@RequestMapping("/api/menu")
@Tag(name = "Menu", description = "User menu tree and menu management APIs")
@AuthenticatedAccess("user menu tree, permission-check and menu-listing reads for the authenticated caller; write operations carry method-level @RequirePermission(MENU_MANAGE)")
public class MenuController {

    @Autowired
    private MenuService menuService;

    @Autowired
    private com.auraboot.framework.menu.service.PlatformManagementNavigation platformNavigation;

    @Autowired
    private UserSpaceService spaces;
    @Autowired
    private I18nService messages;
    @Autowired
    private InboxService inbox;

    @Autowired
    private com.auraboot.framework.saas.config.service.SystemConfigService config;
    @Autowired
    private com.auraboot.framework.saas.bootstrap.BootstrapEngineService bootstrap;
    @Autowired
    private com.auraboot.framework.saas.config.service.SystemModeService mode;

    @Autowired
    private com.auraboot.framework.menu.service.ShellReads shellReads;

    public record PageInitialization(MenuService.CurrentNavigation navigation,
                                     List<UserSpaceDTO> spaces, Map<String, Object> messages, String messageTag,
                                     Integer pendingCount, String pagePath, Boolean allowed,
                                     com.auraboot.framework.saas.bootstrap.dto.BootstrapStatusResponse bootstrapStatus,
                                     com.auraboot.framework.auth.dto.AccessPolicyResponse accessPolicy) {}

    @Autowired private DashboardService dashboards;
    @Autowired private com.auraboot.framework.permission.service.UserPermissionService userPermissions;
    @Autowired private WorkbenchStatsService statistics;
    @Autowired private UserEngagementService engagements;

    public record HomeInitialization(PageInitialization shell, DashboardDTO dashboard,
            WorkbenchStatsDTO statistics, List<UserEngagementDTO> engagements, List<InboxItemResponse> preview,
            String messageTag) {}

    // The i18n service replaces the map on reload. Weak identity keys prevent
    // reuse after eviction and never retain old translations or login details.
    private final com.github.benmanes.caffeine.cache.Cache<Map<String, Object>, String> messageTags =
            com.github.benmanes.caffeine.cache.Caffeine.newBuilder().weakKeys().maximumSize(256).build();

    // One verified request principal for both loaders and the initial widget reads.
    // Never replay a session verdict on the stream or on subsequent interactions.
    @GetMapping("/session/home")
    @ResponseBody
    @RequirePermission(MetaPermission.DASHBOARD_READ)
    @Operation(summary = "Read the authenticated home shell and personal workbench")
    public ApiResponse<HomeInitialization> initializeHome(@CurrentUserId Long userId, @RequestParam String locale,
            @RequestParam(required = false) String messageTag,
            jakarta.servlet.http.HttpServletResponse response) {
        return loadHome(userId, locale, messageTag, response, true);
    }

    @GetMapping("/session/landing")
    @ResponseBody
    @Operation(summary = "Initialize role navigation with workbench data only for dashboard readers")
    public ApiResponse<HomeInitialization> initializeLanding(@CurrentUserId Long userId, @RequestParam String locale,
            @RequestParam(required = false) String messageTag,
            jakarta.servlet.http.HttpServletResponse response) {
        return loadHome(userId, locale, messageTag, response, false);
    }

    private ApiResponse<HomeInitialization> loadHome(Long userId, String locale, String messageTag,
            jakarta.servlet.http.HttpServletResponse response, boolean dashboardPermissionEnforced) {
        response.setHeader("Cache-Control", "private, no-store");
        Long tenant = MetaContext.getCurrentTenantId();
        if (tenant == null || userId == null || !userId.equals(MetaContext.getCurrentUserId())
                || !locale.matches("[a-zA-Z0-9_-]{1,40}")) {
            return ApiResponse.error("Invalid home initialization context");
        }
        // The dashboard-only endpoint is guarded by its interceptor. Role landing
        // must check this principal before even looking up a personal workbench.
        boolean includeDashboard = dashboardPermissionEnforced
                || userPermissions.hasPermission(userId, MetaPermission.DASHBOARD_READ);
        return shellReads.initialize(tenant, userId, () -> {
            if (!includeDashboard) {
                var shell = readPage(tenant, userId, locale, null, null, messageTag).getData();
                return ApiResponse.success(new HomeInitialization(shell, null, null, null, null, shell.messageTag()));
            }
            var dashboard = dashboards.existingHomeWorkbench();
            if (dashboard == null) dashboard = dashboards.getOrCreateWorkbench();
            var types = new java.util.HashSet<String>();
            if (dashboard.getWidgets() != null) {
                dashboard.getWidgets().forEach(widget -> types.add(widget.path("type").asText()));
            }
            var counts = types.contains("StatsRowWidget") ? optionalRead("counts", statistics::homeCounts) : null;
            var shell = readPage(tenant, userId, locale, null, counts, messageTag).getData();
            var shortcuts = types.contains("ShortcutsWidget") || types.contains("RecentWidget")
                    ? optionalRead("engagements", () -> engagements.workbench(userId, tenant)) : null;
            var preview = types.contains("InboxWidget") ? optionalRead("preview", () ->
                    inbox.listWithoutTotal(userId, tenant, null, "pending", 1, 8).getRecords().stream()
                            .map(InboxItemResponse::from).toList()) : null;
            return ApiResponse.success(new HomeInitialization(shell, dashboard,
                    counts == null ? null : counts.statistics(), shortcuts, preview, shell.messageTag()));
        });
    }

    @GetMapping("/session/initial")
    @ResponseBody
    @Operation(summary = "Initialize the authenticated home or list shell in one request")
    public ApiResponse<PageInitialization> initializePage(
            @CurrentUserId Long userId, @RequestParam String locale,
            @RequestParam(required = false) String pagePath,
            @RequestParam(required = false) String messageTag,
            jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        if (!locale.matches("[a-zA-Z0-9_-]{1,40}") ||
                (pagePath != null && !pagePath.matches("/p/[a-zA-Z0-9_-]{1,255}"))) {
            return ApiResponse.error("Invalid page initialization parameters");
        }
        Long tenant = MetaContext.getCurrentTenantId();
        return shellReads == null ? readPage(tenant, userId, locale, pagePath, null, messageTag)
                : shellReads.initialize(tenant, userId, () -> readPage(tenant, userId, locale, pagePath, null, messageTag));
    }

    private ApiResponse<PageInitialization> readPage(Long tenant, Long userId, String locale, String pagePath,
            WorkbenchStatsService.HomeCounts counts, String messageTag) {
        // Space resolution also reads deployment mode and the default tenant.
        optionalRead("page settings", () -> {
            config.preloadPageSettings();
            return true;
        });
        var userSpaces = optionalRead("spaces", () -> spaces.listForUser(userId));
        var navigation = menuService.getCurrentNavigation();
        // Navigation and access checks are mandatory. Optional display data may fall
        // back to its original endpoint without re-fetching or weakening identity.
        Boolean allowed = pagePath == null ? null
                : mayOpen(menuService.getByPath(tenant, pagePath), userId, tenant);
        // Only the current tenant's resolved map can validate a dictionary hint.
        var dictionary = optionalRead("messages", () -> messages.getI18nData(locale));
        String tag = dictionary == null ? null
                : messageTags.get(dictionary, ignored -> java.util.UUID.randomUUID().toString());
        return ApiResponse.success(new PageInitialization(navigation,
                userSpaces, tag != null && tag.equals(messageTag) ? null : dictionary, tag,
                counts != null ? Integer.valueOf(counts.visiblePending()) : tenant == null ? null : optionalRead("pending", () -> inbox.getPendingCount(userId, tenant)),
                pagePath, allowed,
                optionalRead("bootstrap", () -> com.auraboot.framework.saas.bootstrap.PublicPageSettings.status(config, bootstrap)),
                optionalRead("policy", () -> com.auraboot.framework.saas.bootstrap.PublicPageSettings.policy(mode))));
    }

    private static <T> T optionalRead(String part, java.util.function.Supplier<T> read) {
        try {
            return read.get();
        } catch (RuntimeException error) {
            org.slf4j.LoggerFactory.getLogger(MenuController.class)
                    .warn("Page initialization omitted {} ({})", part, error.getClass().getSimpleName());
            return null;
        }
    }

    private boolean mayOpen(Menu menu, Long userId, Long tenantId) {
        return menu == null || menu.getPermissionCode() == null || menu.getPermissionCode().isBlank()
                || menuService.hasMenuPermission(userId, menu.getPermissionCode(), tenantId);
    }

    @GetMapping("/session")
    @ResponseBody
    @Operation(summary = "Read current user information and authorized navigation together")
    public ApiResponse<MenuService.CurrentNavigation> getCurrentNavigation(jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        return ApiResponse.success(menuService.getCurrentNavigation());
    }

    /**
     * 获取当前用户的菜单树
     * 用于前端动态渲染菜单
     */
    @GetMapping("/user")
    @ResponseBody
    @Operation(summary = "Get user menu tree", description = "Returns the sidebar menu tree for the current authenticated user based on their roles and permissions.")
    public ApiResponse<List<Menu>> getUserMenus(
            @CurrentUserId Long userId ) {

        List<Menu> menuTree = menuService.getUserMenuTree(userId, MetaContext.getCurrentTenantId());
        return ApiResponse.success(platformNavigation.append(menuTree, userId, MetaContext.getCurrentTenantId()));
    }

    /**
     * 获取所有菜单树
     * 用于管理员配置菜单权限
     */
    @GetMapping("/all")
    @ResponseBody
    public ApiResponse<List<Menu>> getAllMenus() {
        List<Menu> menuTree = menuService.getAllMenuTree();
        return ApiResponse.success(menuTree);
    }

    /**
     * 根据类型获取菜单列表
     * @param type 菜单类型：0=目录，1=菜单，2=按钮
     */
    @GetMapping("/type/{type}")
    @ResponseBody
    public ApiResponse<List<Menu>> getMenusByType(@PathVariable("type") Integer type) {
        List<Menu> menus = menuService.getMenusByType(type);
        return ApiResponse.success(menus);
    }

    /**
     * 根据角色ID获取菜单列表
     * 用于角色权限配置
     */
    @GetMapping("/role/{roleId}")
    @ResponseBody
    public ApiResponse<List<Menu>> getMenusByRole(@PathVariable("roleId") Long roleId) {
        List<Menu> menus = menuService.getMenusByRoleId(roleId);
        return ApiResponse.success(menus);
    }

    /**
     * 检查用户菜单权限
     * 用于前端路由守卫
     */
    @GetMapping("/permission/check")
    @ResponseBody
    public ApiResponse<Boolean> checkMenuPermission(
            @CurrentUserId Long userId,
            @RequestParam("permissionCode") String permissionCode
            ) {
        boolean hasPermission = menuService.hasMenuPermission(userId, permissionCode, MetaContext.getCurrentTenantId());
        return ApiResponse.success(hasPermission);
    }


    /**
     * 获取用户按钮权限列表
     * 用于前端按钮级权限控制
     */
    @GetMapping("/buttons")
    @ResponseBody
    public ApiResponse<List<String>> getUserButtonPermissions(
            @CurrentUserId Long userId
            ) {
        List<String> buttonPermissions = menuService.getUserButtonPermissions(userId,  MetaContext.getCurrentTenantId());
        return ApiResponse.success(buttonPermissions);
    }

    /**
     * 创建菜单
     * 管理员功能
     */
    @PostMapping("/create")
    @ResponseBody
    @RequirePermission(MetaPermission.MENU_MANAGE)
    public ApiResponse<Menu> createMenu(
            @RequestBody Menu menu,
            @CurrentUserId Long userId) {
        throw new RootUnCheckedException(ResponseCode.BadParam,"Use revisioned navigation configuration to create menus");
    }

    /**
     * 更新菜单
     * 管理员功能
     */
    @PutMapping("/update")
    @ResponseBody
    @RequirePermission(MetaPermission.MENU_MANAGE)
    public ApiResponse<Menu> updateMenu(
            @RequestBody Menu menu,
            @CurrentUserId Long userId) {
        throw new RootUnCheckedException(ResponseCode.BadParam,"Use revisioned navigation configuration to update menus");
    }

    /**
     * 删除菜单
     * 管理员功能
     */
    @DeleteMapping("/{menuId}")
    @ResponseBody
    @RequirePermission(MetaPermission.MENU_MANAGE)
    public ApiResponse<Boolean> deleteMenu(@PathVariable("menuId") Long menuId) {
        throw new RootUnCheckedException(ResponseCode.BadParam,"Use revisioned navigation configuration to remove menus");
    }

    /**
     * 根据ID获取菜单详情
     */
    @GetMapping("/{menuId}")
    @ResponseBody
    public ApiResponse<Menu> getMenuById(@PathVariable("menuId") Long menuId) {
        Menu menu = menuService.getById(menuId);

        return ApiResponse.success(menu);
    }

    /**
     * 根据路径获取菜单配置
     * 用于动态路由解析
     */
    @GetMapping("/by-path")
    @ResponseBody
    public ApiResponse<Menu> getMenuByPath(
            @CurrentUserId Long userId,
            @RequestParam("path") String path) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return shellReads == null ? authorizedMenu(tenantId, userId, path)
                : shellReads.initialize(tenantId, userId, () -> authorizedMenu(tenantId, userId, path));
    }

    private ApiResponse<Menu> authorizedMenu(Long tenantId, Long userId, String path) {
        // Reuse versioned inputs only. Re-evaluate access for every request.
        Menu menu = menuService.getByPath(tenantId, path);
        if (!mayOpen(menu, userId, tenantId)) {
            throw new RootUnCheckedException(ResponseCode.FORBIDDEN, "Access denied for menu path: " + path);
        }
        return ApiResponse.success(menu);
    }

    /**
     * Get parent menu options (directories) for mount dialog
     * Returns list of directory-type menus as {value, label} options
     */
    @GetMapping("/parent-options")
    @ResponseBody
    public ApiResponse<List<Map<String, Object>>> getParentOptions() {
        List<Menu> directories = menuService.getMenusByType(0);
        List<Map<String, Object>> options = new ArrayList<>();
        for (Menu dir : directories) {
            Map<String, Object> option = new HashMap<>();
            option.put("value", dir.getCode());
            option.put("label", dir.getName());
            options.add(option);
        }
        return ApiResponse.success(options);
    }
}

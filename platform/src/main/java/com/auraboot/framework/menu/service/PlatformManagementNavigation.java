package com.auraboot.framework.menu.service;

import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.meta.entity.payload.ExtensionBean;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.tenant.service.UserSpaceService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

/** The console switches spaces and is available only to platform administrators. */
@Service
@RequiredArgsConstructor
public class PlatformManagementNavigation {
    private final UserSpaceService spaces;

    public List<Menu> append(List<Menu> menus, Long userId, Long tenantId) {
        if (tenantId == null || userId == null || spaces.listForUser(userId).stream().noneMatch(space ->
                "platform".equals(space.getSpaceType()) && space.getRoleCodes().contains("platform_admin"))) {
            return menus;
        }

        var result = new ArrayList<>(menus);
        Menu system = result.stream()
                .filter(menu -> MetaPermission.SYSTEM_MANAGEMENT.equals(menu.getCode()))
                .findFirst()
                .orElseGet(() -> {
                    Menu group = new Menu();
                    group.setPid("system-nav-system_management");
                    group.setCode(MetaPermission.SYSTEM_MANAGEMENT);
                    group.setName("System Management");
                    group.setI18nKey("permission.module.系统管理");
                    group.setIcon("tool");
                    group.setType(0);
                    group.setOrderNo(950);
                    result.add(group);
                    return group;
                });

        Menu console = new Menu();
        console.setPid("system-nav-platform_console_entry");
        console.setName("Platform Console");
        console.setI18nKey("header.platform_console");
        console.setPath("/platform/plugins");
        console.setIcon("settings");
        console.setType(1);
        console.setOrderNo(100);
        var extension = new ExtensionBean();
        extension.setDynamicProperty("navigationOpening", "platform");
        console.setExtension(extension);
        var children = system.getChildren() == null
                ? new ArrayList<Menu>()
                : new ArrayList<>(system.getChildren());
        children.add(console);
        system.setChildren(children);
        return result;
    }
}

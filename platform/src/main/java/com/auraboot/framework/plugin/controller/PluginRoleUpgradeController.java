package com.auraboot.framework.plugin.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.plugin.service.PluginRoleUpgrade;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

/** Separate from import so plugin content alone can never authorize a grant change. */
@RestController
@RequestMapping("/api/plugins")
@RequiredArgsConstructor
public class PluginRoleUpgradeController {
    private final PluginRoleUpgrade upgrades;

    @PostMapping("/role-grants/upgrade")
    @RequirePermission(MetaPermission.ROLE_MANAGE)
    public ApiResponse<Integer> upgradePluginRoleGrants(@RequestBody PluginRoleUpgrade.PluginGrantUpgradeRequest request) {
        return ApiResponse.success(upgrades.apply(request));
    }
}

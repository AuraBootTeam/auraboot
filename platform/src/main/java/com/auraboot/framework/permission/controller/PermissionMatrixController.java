package com.auraboot.framework.permission.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.permission.service.PermissionExplanationService;
import com.auraboot.framework.permission.engine.model.PermissionExplanation;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.dto.DataScopeUpdateRequest;
import com.auraboot.framework.permission.dto.PermissionGrantRequest;
import com.auraboot.framework.permission.dto.RoleDefaultScopeRequest;
import com.auraboot.framework.permission.dto.PermissionMatrixDTO;
import com.auraboot.framework.permission.service.DataScopeService;
import com.auraboot.framework.permission.service.PermissionMatrixService;
import com.auraboot.framework.permission.service.PermissionPolicyService;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.service.RoleService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;

import static com.auraboot.framework.common.constant.ResponseCode.BadParam;

import java.util.List;
import java.util.Map;

/**
 * Permission Matrix Controller
 *
 * <p>Provides structured permission data for the matrix UI:
 * Module -> Resource -> Action with granted/revoked status per role.
 *
 * <p>Endpoints:
 * <ul>
 *   <li>GET /api/permissions/matrix - Get full permission matrix</li>
 *   <li>GET /api/permissions/matrix/{roleId} - Get matrix with role grants</li>
 *   <li>PUT /api/permissions/matrix/{roleId}/batch - Batch update role permissions</li>
 * </ul>
 */
@Slf4j
@RestController
@RequestMapping("/api/permissions/matrix")
@RequiredArgsConstructor
@Validated
@RequirePermission(MetaPermission.PERMISSION_MANAGE)
@Tag(name = "Permission Matrix", description = "Permission matrix for role management")
public class PermissionMatrixController {

    private final PermissionMatrixService matrixService;
    private final RoleService roleService;
    private final DataScopeService dataScopeService;
    private final PermissionPolicyService policyService;
    private final PermissionExplanationService permissionExplanationService;

    /**
     * Get the full permission matrix (no role context, all granted=false).
     */
    @GetMapping
    @Operation(summary = "Get permission matrix")
    public ApiResponse<PermissionMatrixDTO> getMatrix() {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(matrixService.getMatrix(tenantId));
    }

    /**
     * Get the permission matrix for a specific role, with granted flags set.
     *
     * @param rolePid Role PID (string identifier, avoids BigInt precision loss)
     */
    @GetMapping("/{rolePid}")
    @RequirePermission(MetaPermission.ROLE_READ)
    @Operation(summary = "Get permission matrix for role")
    public ApiResponse<PermissionMatrixDTO> getMatrixForRole(@PathVariable String rolePid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        return ApiResponse.success(matrixService.getMatrixForRole(tenantId, role.getId()));
    }

    /**
     * Batch update role permissions from matrix checkbox changes.
     *
     * @param rolePid Role PID (string identifier, avoids BigInt precision loss)
     * @param grants List of grant/revoke requests
     */
    @PutMapping("/{rolePid}/batch")
    @Operation(summary = "Batch update role permissions")
    public ApiResponse<Void> batchUpdate(
            @PathVariable String rolePid,
            @RequestBody @Valid List<PermissionGrantRequest> grants) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        log.info("Batch updating permissions for role: rolePid={}, count={}", rolePid, grants.size());
        matrixService.batchUpdateRolePermissions(role.getId(), grants);
        return ApiResponse.success();
    }

    @PutMapping("/{rolePid}/grant-self-read/{permissionPid}")
    @Operation(summary = "Add creator-only model read access to a role")
    public ApiResponse<Void> grantSelfRead(@PathVariable String rolePid, @PathVariable String permissionPid) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        matrixService.grantSelfRead(role.getId(), permissionPid);
        return ApiResponse.success();
    }

    /**
     * Update data scope configuration for a specific role+resource+action combination.
     *
     * @param rolePid Role PID (string identifier, avoids BigInt precision loss)
     * @param request Scope update request containing resourceCode, actionCode, scopeType, mergeStrategy
     */
    @PutMapping("/{rolePid}/scope")
    @Operation(summary = "Update data scope for role+resource+action")
    public ApiResponse<Void> updateScope(
            @PathVariable String rolePid,
            @RequestBody DataScopeUpdateRequest request) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        matrixService.setRoleScope(tenantId,role.getId(),request);
        return ApiResponse.success();
    }

    /**
     * Get the role's default DATA-scope tier (permission v2 ② dimension). Null = no default
     * (per-action, deny-by-default).
     *
     * @param rolePid Role PID
     */
    @GetMapping("/{rolePid}/default-scope")
    @RequirePermission(MetaPermission.ROLE_READ)
    @Operation(summary = "Get role default data scope")
    public ApiResponse<String> getDefaultScope(@PathVariable String rolePid) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        return ApiResponse.success(role.getDefaultDataScopeType());
    }

    /**
     * Set the role's default DATA-scope tier: persists the default (newly-granted permissions inherit
     * it) AND materializes it onto the role's current grants.
     *
     * @param rolePid Role PID
     * @param request Body with scopeType (all/dept_and_sub/team/dept/self/none; null clears)
     */
    @PutMapping("/{rolePid}/default-scope")
    @Operation(summary = "Set role default data scope")
    public ApiResponse<Void> setDefaultScope(
            @PathVariable String rolePid,
            @RequestBody RoleDefaultScopeRequest request) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        log.info("Setting role default data scope: rolePid={}, scopeType={}", rolePid, request.scopeType());
        matrixService.setDefaultRoleScope(tenantId,role.getId(),request.scopeType());
        return ApiResponse.success();
    }

    /**
     * Get policy values for a specific role+permission combination.
     *
     * @param rolePid       Role PID
     * @param permissionPid Permission PID
     */
    @GetMapping("/{rolePid}/policy/{permissionPid}")
    @Operation(summary = "Get policy values for role+permission")
    public ApiResponse<Map<String, Object>> getPolicy(
            @PathVariable String rolePid,
            @PathVariable String permissionPid) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        Long permissionId = matrixService.findPermissionIdByPid(permissionPid);
        Map<String, Object> policy = policyService.getPolicy(role.getId(), permissionId);
        return ApiResponse.success(policy);
    }

    /**
     * Set policy values for a specific role+permission combination.
     *
     * @param rolePid       Role PID
     * @param permissionPid Permission PID
     * @param request       Original revision and policy parameter values
     */
    @PutMapping("/{rolePid}/policy/{permissionPid}")
    @Operation(summary = "Set policy values for role+permission")
    public ApiResponse<Void> setPolicy(
            @PathVariable String rolePid,
            @PathVariable String permissionPid,
            @RequestBody PolicySaveRequest request) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        Long permissionId = matrixService.findPermissionIdByPid(permissionPid);
        log.info("Setting policy for role+permission: rolePid={}, permissionPid={}, keys={}",
                rolePid, permissionPid, request.values() == null ? java.util.Set.of() : request.values().keySet());
        policyService.savePolicySnapshot(role.getId(), permissionId, request.expectedRevision(), request.values());
        return ApiResponse.success();
    }

    public record PolicySaveRequest(
            @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED)
            String expectedRevision,
            @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED)
            Map<String, Object> values) {}

    @GetMapping("/{rolePid}/policy/{permissionPid}/snapshot")
    @Operation(summary = "Read policy values and the grant revision required for saving")
    public ApiResponse<PermissionPolicyService.PolicySnapshot> getPolicySnapshot(
            @PathVariable String rolePid, @PathVariable String permissionPid) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        Long permissionId = matrixService.findPermissionIdByPid(permissionPid);
        return ApiResponse.success(policyService.getPolicySnapshot(role.getId(), permissionId));
    }

    /**
     * Explain WHY a permission decision was made — for audit/compliance.
     *
     * @param memberId member (user) ID
     * @param resource resource identifier (e.g. model code)
     * @param action   action identifier (e.g. "view", "create", "edit", "delete")
     * @param recordPid optional target record pid
     */
    @GetMapping("/explain")
    @Operation(summary = "Explain permission decision for audit")
    @SuppressWarnings("java/csrf-unprotected-request-type")
    public ApiResponse<PermissionExplanation> explain(
            @RequestParam Long memberId,
            @RequestParam String resource,
            @RequestParam String action,
            @RequestParam(required = false) String recordPid) {
        log.debug("Explaining permission decision: memberId={}, resource={}, action={}, recordPid={}",
                memberId, resource, action, recordPid);
        return ApiResponse.success(permissionExplanationService.explain(memberId, resource, action, recordPid));
    }

}

package com.auraboot.framework.rbac.controller;

import com.auraboot.framework.application.tenant.ApplicationCatalogPolicy;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.rbac.dto.RoleMemberDTO;
import com.auraboot.framework.rbac.dto.RoleMemberTreeResponse;
import com.auraboot.framework.rbac.dto.AddRoleMembersRequest;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.rbac.service.RoleMemberService;
import com.auraboot.framework.rbac.service.RoleService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

import java.util.List;

import static com.auraboot.framework.common.constant.ResponseCode.BadParam;

/**
 * REST controller for managing role memberships.
 * Allows viewing, adding, and removing members from a role.
 * Uses role PID (string) in URL path to avoid JavaScript BigInt precision loss.
 */
@RestController
@RequestMapping("/api/roles/{rolePid}/members")
@Tag(name = "Role Members", description = "Role membership management")
@RequiredArgsConstructor
public class RoleMemberController {

    private final RoleMemberService roleMemberService;
    private final RoleService roleService;
    private final ApplicationCatalogPolicy catalogPolicy;

    private Long resolveRoleId(String rolePid, boolean assigning) {
        Role role = roleService.findByPid(rolePid);
        if (role == null) {
            throw new RootUnCheckedException(BadParam, "Role not found by PID: " + rolePid);
        }
        Long tenantId = MetaContext.getCurrentTenantId();
        if (assigning && tenantId != null && !catalogPolicy.read(tenantId).role(role.getCode())) {
            throw new RootUnCheckedException(BadParam, "Role is outside the application catalog");
        }
        return role.getId();
    }

    @GetMapping
    @RequirePermission(MetaPermission.ROLE_READ)
    @Operation(summary = "Get members of a role")
    public ApiResponse<PaginationResult<RoleMemberDTO>> getMembers(
            @PathVariable String rolePid,
            @RequestParam(defaultValue = "1") int pageNum,
            @RequestParam(defaultValue = "20") int pageSize) {
        return ApiResponse.success(roleMemberService.getMembers(resolveRoleId(rolePid, false), pageNum, pageSize));
    }

    @PostMapping
    @RequirePermission(MetaPermission.USER_ROLE_MANAGE)
    @Operation(summary = "Add members to a role")
    public ApiResponse<Void> addMembers(
            @PathVariable String rolePid,
            @RequestBody List<String> memberPids) {
        roleMemberService.addMembers(resolveRoleId(rolePid, true), memberPids);
        return ApiResponse.success();
    }

    @PostMapping("/assign")
    @RequirePermission(MetaPermission.USER_ROLE_MANAGE)
    @Operation(summary = "Add permanent or time-bounded members to a role")
    public ApiResponse<Void> assignMembers(
            @PathVariable String rolePid,
            @RequestBody AddRoleMembersRequest request) {
        roleMemberService.addMembers(resolveRoleId(rolePid, true), request.getMemberPids(),
                request.getEffectiveDate(), request.getExpiryDate());
        return ApiResponse.success();
    }

    @PostMapping("/remove")
    @RequirePermission(MetaPermission.USER_ROLE_MANAGE)
    @Operation(summary = "Remove members from a role")
    public ApiResponse<Void> removeMembers(
            @PathVariable String rolePid,
            @RequestBody List<String> memberPids) {
        roleMemberService.removeMembers(resolveRoleId(rolePid, false), memberPids);
        return ApiResponse.success();
    }

    @GetMapping("/candidates")
    @RequirePermission(MetaPermission.ROLE_READ)
    @Operation(summary = "Get candidate members not yet assigned to this role")
    public ApiResponse<List<RoleMemberDTO>> getCandidates(
            @PathVariable String rolePid,
            @RequestParam(required = false) String keyword) {
        return ApiResponse.success(roleMemberService.getCandidates(resolveRoleId(rolePid, true), keyword));
    }

    @GetMapping("/member-tree")
    @RequirePermission(MetaPermission.ROLE_READ)
    @Operation(summary = "Get the department-user tree annotated with role assignment status")
    public ApiResponse<RoleMemberTreeResponse> getMemberTree(@PathVariable String rolePid) {
        return ApiResponse.success(roleMemberService.getMemberTree(resolveRoleId(rolePid, false)));
    }
}

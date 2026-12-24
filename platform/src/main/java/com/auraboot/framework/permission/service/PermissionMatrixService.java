package com.auraboot.framework.permission.service;

import com.auraboot.framework.permission.dto.PermissionGrantRequest;
import com.auraboot.framework.permission.dto.PermissionMatrixDTO;

import java.util.List;

/**
 * Permission Matrix Service
 *
 * <p>Transforms the flat permission tree into a structured
 * Module -> Resource -> Action matrix for the permission management UI.
 */
public interface PermissionMatrixService {

    /**
     * Resolve a permission PID for the matrix policy endpoints.
     *
     * @param permissionPid Permission PID
     * @return Permission ID
     * @throws com.auraboot.framework.exception.RootUnCheckedException if absent
     */
    Long findPermissionIdByPid(String permissionPid);

    /**
     * Get the full permission matrix (all permissions, none granted).
     *
     * @param tenantId Tenant ID
     * @return Permission matrix
     */
    PermissionMatrixDTO getMatrix(Long tenantId);

    /**
     * Get the permission matrix for a specific role, with granted flags set.
     *
     * @param tenantId Tenant ID
     * @param roleId   Role ID
     * @return Permission matrix with granted status
     */
    PermissionMatrixDTO getMatrixForRole(Long tenantId, Long roleId);

    /**
     * Batch update role permissions based on matrix checkbox changes.
     *
     * @param roleId Role ID
     * @param grants List of permission grant/revoke requests
     */
    void batchUpdateRolePermissions(Long roleId, List<PermissionGrantRequest> grants);

    /**
     * Apply (overwrite) a data-scope tier onto every permission the role currently holds. Backs the
     * ② "modify scope" drawer: the chosen scope becomes the role's effective scope across all current
     * grants. The role-level default ({@code RoleService#setDefaultDataScopeType}) governs future
     * grants; this materializes it onto the existing ones.
     *
     * @param tenantId  Tenant ID
     * @param roleId    Role ID
     * @param scopeType Data-scope tier (all/dept_and_sub/dept/self/none)
     */
    void applyDefaultScopeToCurrentGrants(Long tenantId, Long roleId, String scopeType);

    /** Administrative action-scope boundary; internal metadata writers do not use this entry. */
    void setRoleScope(Long tenantId, Long roleId, com.auraboot.framework.permission.dto.DataScopeUpdateRequest request);

    /** Atomically change the future default and materialize it on the role's current grants. */
    void setDefaultRoleScope(Long tenantId, Long roleId, String scopeType);

    /** Grant a new model read with creator scope in one transaction. Never replace a tenant's existing scope. */
    void grantSelfRead(Long roleId, String permissionPid);
}

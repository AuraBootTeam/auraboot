package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.application.security.AdminRoleChecker;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.enums.RoleCodes;
import com.auraboot.framework.permission.service.SnapshotTransactionMemo;
import com.auraboot.framework.permission.service.UserPermissionService;
import io.micrometer.observation.annotation.Observed;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.beans.factory.annotation.Value;

import java.util.*;
import java.util.function.BooleanSupplier;
import com.auraboot.framework.permission.service.DomainCommandAuthorization;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * User Permission Service Implementation
 * 
 * <p>Resolves user permissions through {@link PermissionSnapshotCache}.
 * 
 * <p>Cache Hierarchy:
 * <pre>
 * permission-catalog (tenant)
 * user-role-snapshots (tenant + user)
 * role-permission-snapshots (tenant + role + date)
 * user-permissions (tenant + user + date)
 * </pre>
 * 
 * <p>Eviction Strategy:
 * <ul>
 *   <li>Role-Permission changed → Evict all users of that role</li>
 *   <li>User-Role changed → Evict that user</li>
 *   <li>Release rollback → Clear all caches</li>
 * </ul>
 * 
 * @author AuraBoot Platform
 * @since V4
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class UserPermissionServiceImpl implements UserPermissionService {

    @Override
    public Set<String> getCurrentEffectiveRoleCodes() {
        if(!MetaContext.exists())return Set.of();
        Long tenant=MetaContext.getCurrentTenantId(),user=MetaContext.getCurrentUserId(),member=MetaContext.getCurrentMemberId();
        if(tenant==null || tenant<=0 || user==null || member==null) return Set.of();
        var ids=new LinkedHashSet<>(permissionSnapshotCache.getUserRoleIds(tenant,user,member));
        var baseline=roleMapper.findByTenantIdAndCode(tenant,"tenant_member");
        if(baseline!=null && baseline.getId()!=null) ids.add(baseline.getId());
        if(ids.isEmpty()) return Set.of();
        var codes=new LinkedHashSet<String>();
        for(var role:roleMapper.selectBatchIds(ids)) {
            if(Objects.equals(tenant,role.getTenantId()) && Boolean.FALSE.equals(role.getDeletedFlag())
                    && "active".equalsIgnoreCase(role.getStatus()) && role.getCode()!=null && !role.getCode().isBlank()) codes.add(role.getCode());
        }
        return Collections.unmodifiableSet(codes);
    }
    private final PermissionSnapshotCache permissionSnapshotCache;
    private final com.auraboot.framework.application.security.AdminRoleChecker adminRoleChecker;
    private final com.auraboot.framework.rbac.mapper.RoleMapper roleMapper;
    private final com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog applicationRuntimeDefinitionCatalog;

    @Value("${aura.application.default-code:}")
    private String defaultApplicationCode;

    @Value("${aura.application.definition-read.runtime-primary-enabled:false}")
    private boolean applicationRuntimePrimaryEnabled;
    
    /**
     * Get user's permission IDs (with cache)
     * 
     * <p>Cache Strategy:
     * <ul>
     *   <li>Cache Name: user-permissions</li>
     *   <li>Cache Key: tenant + user + effective date</li>
     *   <li>TTL: 5 minutes in the dedicated security cache manager</li>
     * </ul>
     * 
     * <p>Query Logic:
     * <ol>
     *   <li>Query all roles assigned to the user</li>
     *   <li>Query all permissions bound to those roles</li>
     *   <li>Filter by GRANT type and effective date</li>
     *   <li>Return distinct permission IDs</li>
     * </ol>
     * 
     * @param userId User ID
     * @return Set of permission IDs
     */
    @Override
    public Set<Long> getUserPermissionIds(Long userId) {
        if (userId == null || !MetaContext.exists()) {
            return Collections.emptySet();
        }
        Long tenantId = MetaContext.getCurrentTenantId();
        if (tenantId == null) {
            log.warn("Tenant context missing when loading user permissions: userId={}", userId);
            return Collections.emptySet();
        }
        Long memberId = MetaContext.getCurrentMemberId();
        if (memberId == null) {
            log.warn("MemberId not available in MetaContext for userId={}, cannot resolve permissions", userId);
            return Collections.emptySet();
        }
        return permissionSnapshotCache.getEffectivePermissionIds(tenantId, userId, memberId);
    }

    @Override
    public Set<String> getUserPermissionCodes(Long userId) {
        if (userId == null) {
            return Collections.emptySet();
        }
        if (!MetaContext.exists()) {
            return Collections.emptySet();
        }
        Long tenantId = MetaContext.getCurrentTenantId();
        LinkedHashSet<String> codes = new LinkedHashSet<>(permissionSnapshotCache.resolvePermissionCodes(
                tenantId, getUserPermissionIds(userId)));
        Long memberId = MetaContext.getCurrentMemberId();
        if (releaseReadsEnabled() && memberId != null) {
            Set<String> roleCodes = roleMapper.findByMemberIdAndTenantId(memberId, tenantId).stream()
                    .map(com.auraboot.framework.rbac.entity.Role::getCode)
                    .filter(Objects::nonNull).collect(java.util.stream.Collectors.toSet());
            codes.addAll(applicationRuntimeDefinitionCatalog.permissionsForRoles(
                    tenantId, defaultApplicationCode.trim(), roleCodes));
            if (roleCodes.contains("tenant_admin")) {
                codes.addAll(applicationRuntimeDefinitionCatalog.permissionCodes(
                        tenantId, defaultApplicationCode.trim()));
            }
        }
        return Collections.unmodifiableSet(codes);
    }
    
    /**
     * Evict user's permission cache
     * 
     * <p>Triggers:
     * <ul>
     *   <li>User-Role binding changed</li>
     *   <li>User deleted</li>
     * </ul>
     * 
     * @param userId User ID
     */
    @Override
    public void evictUserPermissions(Long userId) {
        Long tenantId = MetaContext.exists() ? MetaContext.getCurrentTenantId() : null;
        evictUserPermissions(tenantId, userId);
    }

    @Override
    public void evictUserPermissions(Long tenantId, Long userId) {
        permissionSnapshotCache.evictUser(tenantId, userId);
        log.info("Evicted user permission snapshots: tenantId={}, userId={}", tenantId, userId);
    }
    
    /**
     * Evict all users' permission cache for a specific role
     * 
     * <p>Triggers:
     * <ul>
     *   <li>Role-Permission binding changed</li>
     *   <li>Role deleted</li>
     * </ul>
     * 
     * <p>The role snapshot is evicted directly. Derived effective-user snapshots are cleared because
     * the implicit baseline role has no membership rows and cannot be safely fanned out by query.
     * 
     * @param roleId Role ID
     */
    @Override
    public void evictRoleUsers(Long roleId) {
        Long tenantId = MetaContext.exists() ? MetaContext.getCurrentTenantId() : null;
        evictRoleUsers(tenantId, roleId);
    }

    @Override
    public void evictRoleUsers(Long tenantId, Long roleId) {
        permissionSnapshotCache.evictRole(tenantId, roleId);
        log.info("Evicted role and effective permission snapshots: tenantId={}, roleId={}",
                tenantId, roleId);
    }
    
    /**
     * Batch get users' permission IDs
     * 
     * <p>Optimization for batch operations.
     * 
     * <p>Implementation:
     * <ul>
     *   <li>Check cache first for each user</li>
     *   <li>Load from database for cache misses</li>
     *   <li>Update cache for loaded users</li>
     * </ul>
     * 
     * @param userIds List of user IDs
     * @return Map of userId -> Set of permission IDs
     */
    @Override
    public Map<Long, Set<Long>> batchGetUserPermissionIds(List<Long> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Collections.emptyMap();
        }
        
        log.debug("Batch loading user permissions: userCount={}", userIds.size());
        
        Map<Long, Set<Long>> result = new HashMap<>();
        
        // Load permissions for each user (cache will be used automatically)
        for (Long userId : userIds) {
            Set<Long> permissionIds = getUserPermissionIds(userId);
            result.put(userId, permissionIds);
        }
        
        log.debug("Batch loaded {} users' permissions", result.size());
        
        return result;
    }
    
    /**
     * Check if user has specific permission by permission code
     * 
     * <p>This method is used by {@link com.auraboot.framework.permission.interceptor.PermissionInterceptor}
     * to check if the current user has the required permission.
     * 
     * <p>Implementation:
     * <ol>
     *   <li>Query permission by code</li>
     *   <li>Check if user has the permission ID</li>
     * </ol>
     * 
     * @param userId User ID
     * @param permissionCode Permission code (e.g., "model.model.manage")
     * @return true if user has the permission
     */
    @Override
    @Observed(name = "permission.check", contextualName = "permission-check")
    public boolean hasPermission(Long userId, String permissionCode) {
        if (!MetaContext.exists()) {
            return false;
        }
        return hasPermission(
                MetaContext.getCurrentTenantId(),
                userId,
                MetaContext.getCurrentMemberId(),
                permissionCode);
    }

    @Override
    public boolean hasPermission(
            Long tenantId,
            Long userId,
            Long memberId,
            String permissionCode) {
        return checkPermission(tenantId, userId, memberId, permissionCode,
                () -> adminRoleChecker.hasRole(tenantId, userId, RoleCodes.TENANT_ADMIN));
    }

    @Override
    @Observed(name = "permission.check", contextualName = "permission-check")
    public String firstGrantedAlias(Long userId, List<String> candidates, DomainCommandAuthorization domains) {
        Integer isolation = TransactionSynchronizationManager.getCurrentTransactionIsolationLevel();
        if (!TransactionSynchronizationManager.isActualTransactionActive() || isolation == null
                || (isolation != TransactionDefinition.ISOLATION_REPEATABLE_READ
                && isolation != TransactionDefinition.ISOLATION_SERIALIZABLE)) {
            return UserPermissionService.super.firstGrantedAlias(userId, candidates, domains);
        }
        if (!MetaContext.exists()) return null;
        Long tenant = MetaContext.getCurrentTenantId();
        Long member = MetaContext.getCurrentMemberId();
        if (tenant == null || userId == null || member == null || !userId.equals(MetaContext.getCurrentUserId())) {
            return null;
        }
        // One synchronous alias decision has no intervening writes. A positive answer returns
        // immediately. Only a negative bootstrap lookup can be reused by the next spelling.
        BooleanSupplier bootstrap = new BooleanSupplier() {
            private boolean denied;
            @Override
            public boolean getAsBoolean() {
                if (denied) return false;
                denied = !adminRoleChecker.hasRole(tenant, userId, RoleCodes.TENANT_ADMIN);
                return !denied;
            }
        };
        for (String code : candidates) {
            Boolean domain = domains.authorize(code);
            if (!MetaContext.exists() || !tenant.equals(MetaContext.getCurrentTenantId())
                    || !member.equals(MetaContext.getCurrentMemberId())
                    || !userId.equals(MetaContext.getCurrentUserId())) return null;
            if (domain != null ? domain : checkPermission(tenant, userId, member, code, bootstrap)) return code;
        }
        return null;
    }

    private boolean checkPermission(Long tenantId, Long userId, Long memberId, String permissionCode,
                                    BooleanSupplier bootstrap) {
        if (tenantId == null || userId == null || memberId == null
                || permissionCode == null || permissionCode.isEmpty()) {
            log.warn("Invalid explicit permission context: tenantId={}, userId={}, memberId={}, permissionCode={}",
                    tenantId, userId, memberId, permissionCode);
            return false;
        }

        if (permissionCode.startsWith("model.") && permissionCode.lastIndexOf('.') > 6) {
            int separator = permissionCode.lastIndexOf('.');
            String model = permissionCode.substring(6, separator), action = permissionCode.substring(separator + 1);
            var candidates = permissionSnapshotCache.hasDomainModel(tenantId, model)
                    ? permissionSnapshotCache.resourcePermissionCodes(tenantId, model, action) : null;
            var ordinary = com.auraboot.framework.permission.engine.evaluator.PermissionCodeCandidates.forResourceAction(model, action);
            if (candidates != null && !candidates.equals(ordinary)) {
                // Published domain ownership is authoritative: retained model grants are policy references only.
                return candidates.stream().anyMatch(code -> hasPermission(tenantId, userId, memberId, code));
            }
        }

        log.debug("Checking permission by explicit member context: tenantId={}, userId={}, memberId={}, permissionCode={}",
                tenantId, userId, memberId, permissionCode);

        if (applicationRuntimePrimaryEnabled && defaultApplicationCode != null
                && !defaultApplicationCode.isBlank()) {
            // Role codes are read from the database; inside one read-only snapshot transaction they cannot change.
            Set<String> roles = SnapshotTransactionMemo.get(new RoleCodesKey(tenantId, memberId),
                    () -> roleMapper.findByMemberIdAndTenantId(memberId, tenantId).stream()
                            .map(com.auraboot.framework.rbac.entity.Role::getCode)
                            .filter(Objects::nonNull)
                            .collect(java.util.stream.Collectors.toUnmodifiableSet()));
            if (applicationRuntimeDefinitionCatalog.permissionsForRoles(
                    tenantId, defaultApplicationCode.trim(), roles).contains(permissionCode)
                    || (roles.contains(RoleCodes.TENANT_ADMIN)
                        && applicationRuntimeDefinitionCatalog.permissionCodes(
                            tenantId, defaultApplicationCode.trim()).contains(permissionCode))) {
                return true;
            }
        }
        var declared = permissionSnapshotCache.resolvePermissionDefinition(tenantId, permissionCode);
        if (declared != null && declared.getExtension() instanceof Map<?,?> extension
                && extension.containsKey("retiredDomainOperation")) return false;
        var alternatives = permissionSnapshotCache.domainPermissionAlternatives(tenantId, permissionCode);
        if (alternatives != null && alternatives.size() > 1) {
            var effectiveDomainIds = permissionSnapshotCache.getEffectivePermissionIds(tenantId, userId, memberId);
            return alternatives.stream().map(code -> permissionSnapshotCache.resolvePermissionId(tenantId, code))
                    .filter(Objects::nonNull).anyMatch(effectiveDomainIds::contains);
        }
        Long permissionId = permissionSnapshotCache.resolvePermissionId(tenantId, permissionCode);
        if (permissionId == null) {
            // #2057 made unregistered codes fail closed. A tenant's own admin
            // must stay able to bootstrap: at FIRST deployment the permission
            // table is empty (permissions arrive WITH the plugin import), so
            // tenant_admin + unregistered code = allow. Registered codes keep
            // the strict path; non-admin users keep failing closed.
            if (bootstrap.getAsBoolean()) {
                log.debug("Permission check result: userId={}, permissionCode={}, tenant_admin bootstrap allowance",
                    userId, permissionCode);
                return true;
            }
            log.debug("Permission check result: userId={}, permissionCode={}, hasPermission=false (unregistered code)",
                userId, permissionCode);
            return false;
        }

        Set<Long> effective = permissionSnapshotCache
                .getEffectivePermissionIds(tenantId, userId, memberId);
        if (effective.contains(permissionId)) {
            log.debug("Permission check result: userId={}, permissionCode={}, hasPermission=true",
                userId, permissionCode);
            return true;
        }
        // A role granted the bootstrap "*" wildcard (tenant template match-all) keeps
        // administering codes that plugin imports registered after the bootstrap.
        Long wildcardId = permissionSnapshotCache.resolvePermissionId(tenantId, "*");
        if (wildcardId != null && effective.contains(wildcardId)) {
            log.debug("Permission check result: userId={}, permissionCode={}, hasPermission=true (wildcard)",
                userId, permissionCode);
            return true;
        }
        log.debug("Permission check result: userId={}, permissionCode={}, hasPermission=false",
            userId, permissionCode);
        return false;
    }

    /**
     * Clear the permissionCode → permissionId cache.
     * Should be called when permission definitions change (plugin import, permission CRUD).
     */
    public void clearPermissionCodeCache() {
        permissionSnapshotCache.clearPermissionCatalogs();
        log.info("Cleared permission catalogs");
    }

    @Override
    public void evictPermissionDefinitions(Long tenantId) {
        permissionSnapshotCache.evictPermissionCatalog(tenantId);
        log.info("Evicted permission catalog: tenantId={}", tenantId);
    }
    
    /**
     * Check if user has specific permission
     * 
     * <p>Convenience method for single permission check.
     * 
     * @param userId User ID
     * @param permissionId Permission ID
     * @return true if user has the permission
     */
    @Override
    public boolean hasPermission(Long userId, Long permissionId) {
        if (userId == null || permissionId == null) {
            return false;
        }
        
        Set<Long> userPermissions = getUserPermissionIds(userId);
        return userPermissions.contains(permissionId);
    }
    
    /**
     * Check if user has all specified permissions (AND logic)
     * 
     * @param userId User ID
     * @param permissionIds List of permission IDs
     * @return true if user has all permissions
     */
    @Override
    public boolean hasAllPermissions(Long userId, List<Long> permissionIds) {
        if (userId == null || permissionIds == null || permissionIds.isEmpty()) {
            return false;
        }
        
        Set<Long> userPermissions = getUserPermissionIds(userId);
        return userPermissions.containsAll(permissionIds);
    }
    
    /**
     * Check if user has any of specified permissions (OR logic)
     * 
     * @param userId User ID
     * @param permissionIds List of permission IDs
     * @return true if user has at least one permission
     */
    @Override
    public boolean hasAnyPermission(Long userId, List<Long> permissionIds) {
        if (userId == null || permissionIds == null || permissionIds.isEmpty()) {
            return false;
        }
        
        Set<Long> userPermissions = getUserPermissionIds(userId);
        
        for (Long permissionId : permissionIds) {
            if (userPermissions.contains(permissionId)) {
                return true;
            }
        }
        
        return false;
    }

    private boolean releaseReadsEnabled() {
        return applicationRuntimePrimaryEnabled && defaultApplicationCode != null
                && !defaultApplicationCode.isBlank() && MetaContext.exists()
                && MetaContext.getCurrentTenantId() != null;
    }

    /** The two inputs the member's role-code lookup depends on. */
    private record RoleCodesKey(Long tenantId, Long memberId) {}
}

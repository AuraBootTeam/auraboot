package com.auraboot.framework.plugin.service;

import com.auraboot.framework.application.security.AdminRoleChecker;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.enums.RoleCodes;
import com.auraboot.framework.permission.service.PermissionService;
import com.auraboot.framework.permission.service.RoleAuthorizationWriteLock;
import com.auraboot.framework.permission.service.RolePermissionService;
import com.auraboot.framework.plugin.entity.PluginResource;
import com.auraboot.framework.plugin.exception.PluginException;
import com.auraboot.framework.plugin.mapper.PluginResourceMapper;
import com.auraboot.framework.rbac.mapper.RolePermissionMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;

/** Compare and swap only the reviewed grants. Preserve retained bindings and their data scopes. */
@Service
@RequiredArgsConstructor
public class PluginRoleUpgrade {
    public record PluginGrantChange(String code, String rolePid, List<String> before, List<String> after) {}
    public record PluginGrantUpgradeRequest(String tenant, String pluginId, String pluginPid, String version, List<PluginGrantChange> changes) {}

    private final RoleAuthorizationWriteLock lock;
    private final AdminRoleChecker admins;
    private final PluginResourceMapper resources;
    private final PermissionService permissions;
    private final RolePermissionService grants;
    private final RolePermissionMapper bindings;

    @Transactional(rollbackFor = Exception.class)
    public int apply(PluginGrantUpgradeRequest request) {
        Long tenant = MetaContext.getCurrentTenantId();
        Long user = MetaContext.getCurrentUserId();
        if (tenant == null || user == null || !tenant.toString().equals(request.tenant()))
            throw new AccessDeniedException("Wrong role upgrade tenant");
        lock.lock();
        if (!admins.hasRole(tenant, user, RoleCodes.TENANT_ADMIN)
                && !admins.hasRole(tenant, user, RoleCodes.PLATFORM_ADMIN))
            throw new AccessDeniedException("Administrator required for plugin role upgrades");
        if (request.changes() == null || request.changes().isEmpty())
            throw new PluginException("Expected explicit role changes");
        Set<String> seen = new HashSet<>();
        for (PluginGrantChange change : request.changes()) {
            if (change == null || change.code() == null || !seen.add(change.code()))
                throw new PluginException("Missing or duplicate role");
            PluginResource receipt = resources.lockOwnedRole(tenant, request.pluginId(), request.pluginPid(),
                    request.version(), change.code(), change.rolePid());
            if (receipt == null || receipt.getImportSnapshot() == null)
                throw new PluginException("Expected an unchanged plugin-owned tenant role: " + change.code());
            Map<String,Object> snapshot = new LinkedHashMap<>(receipt.getImportSnapshot());
            if (!change.code().equals(snapshot.get("code")) || !Objects.equals(snapshot.get("permissions"), change.before())
                    || snapshot.get("permissionPolicies") != null || snapshot.get("dataScopes") != null)
                throw new PluginException("Role baseline or policy mismatch: " + change.code());
            Set<Long> before = resolve(tenant, change.before());
            Set<Long> after = resolve(tenant, change.after());
            Long id = receipt.getResourceId();
            verify(id, before);
            for (Long removed : before) {
                if (!after.contains(removed) && !grants.removePermission(id, removed))
                    throw new PluginException("Grant removal failed");
            }
            List<Long> added = after.stream().filter(p -> !before.contains(p)).toList();
            if (!added.isEmpty() && !grants.assignPermissionsToRole(id, added))
                throw new PluginException("Grant assignment failed");
            verify(id, after);
            snapshot.put("permissions", change.after());
            receipt.setImportSnapshot(snapshot);
            if (resources.updateById(receipt) != 1) throw new PluginException("Role receipt changed");
        }
        return seen.size();
    }

    private Set<Long> resolve(Long tenant, List<String> codes) {
        if (codes == null) throw new PluginException("Explicit permission list required");
        Set<Long> result = new LinkedHashSet<>();
        for (String code : codes) {
            if (code == null || code.isBlank()) throw new PluginException("Blank permission");
            var permission = permissions.findByTenantIdAndCode(tenant, code);
            if (permission == null || permission.getId() == null || !result.add(permission.getId()))
                throw new PluginException("Unresolved or duplicate permission");
        }
        return result;
    }

    private void verify(Long id, Set<Long> expected) {
        if (!expected.equals(new HashSet<>(bindings.findPermissionIdsByRole(id))))
            throw new PluginException("Live role grants differ from reviewed permissions");
    }
}

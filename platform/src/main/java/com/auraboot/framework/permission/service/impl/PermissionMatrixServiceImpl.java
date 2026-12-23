package com.auraboot.framework.permission.service.impl;

import com.auraboot.framework.permission.dto.*;
import com.auraboot.framework.permission.entity.RoleDataScope;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.permission.mapper.PermissionMapper;
import com.auraboot.framework.exception.RootUnCheckedException;

import static com.auraboot.framework.common.constant.ResponseCode.BadParam;
import com.auraboot.framework.permission.service.DataScopeService;
import com.auraboot.framework.permission.service.PermissionMatrixService;
import com.auraboot.framework.permission.service.PermissionPolicyService;
import com.auraboot.framework.permission.service.PermissionService;
import com.auraboot.framework.permission.service.RolePermissionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.postgresql.util.PGobject;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;
import java.util.stream.Collectors;

/**
 * Permission Matrix Service Implementation
 *
 * <p>Transforms the flat permission list into a 3-level hierarchy:
 * Module (level=1) -> Resource (level=2) -> Action (level=3/leaf).
 *
 * <p>If permissions lack a clean 3-level hierarchy, falls back to
 * grouping by resourceType + resourceCode.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class PermissionMatrixServiceImpl implements PermissionMatrixService {
    private final com.auraboot.framework.permission.service.RoleAuthorizationWriteLock authorizationWriteLock;


    private final com.auraboot.framework.permission.service.RoleAuthorizationAuthoringAccess authoringAccess;
    private final com.auraboot.framework.rbac.service.RoleService roles;
    private final PermissionService permissionService;
    private final PermissionMapper permissionMapper;
    private final RolePermissionService rolePermissionService;
    private final DataScopeService dataScopeService;
    private final PermissionPolicyService policyService;
    private final ObjectMapper objectMapper;

    /**
     * Standard action ordering. Actions in this list appear first in fixed order;
     * any custom actions are appended alphabetically.
     */
    private static final List<String> STANDARD_ACTION_ORDER = List.of(
        "read", "create", "update", "delete", "import", "export"
    );

    @Override
    public Long findPermissionIdByPid(String permissionPid) {
        List<Permission> permissions = permissionMapper.findByPids(List.of(permissionPid));
        if (permissions.isEmpty()) {
            throw new RootUnCheckedException(BadParam, "Permission not found by PID: " + permissionPid);
        }
        return permissions.get(0).getId();
    }

    @Override
    public PermissionMatrixDTO getMatrix(Long tenantId) {
        List<PermissionDTO> allActive = permissionService.findAllActive();
        return buildMatrix(allActive, Collections.emptySet(), Collections.emptyMap(), Collections.emptyMap());
    }

    @Override
    public PermissionMatrixDTO getMatrixForRole(Long tenantId, Long roleId) {
        List<PermissionDTO> allActive = permissionService.findAllActive();
        Set<Long> grantedIds = permissionService.findRoleConfiguredPermissions(roleId).stream()
                .map(PermissionDTO::getId).collect(java.util.stream.Collectors.toSet());

        // Build a lookup map: "resourceCode:actionCode" -> RoleDataScope
        List<RoleDataScope> scopes = dataScopeService.getScopesByRole(tenantId, roleId);
        Map<String, RoleDataScope> scopeMap = new HashMap<>();
        for (RoleDataScope scope : scopes) {
            String key = scope.getResourceCode() + ":" + scope.getActionCode();
            scopeMap.put(key, scope);
        }

        // Batch-fetch all policy values for this role in a single SQL query
        Map<Long, Map<String, Object>> policyMap = policyService.getPoliciesByRoleId(roleId);

        return buildMatrix(allActive, grantedIds, scopeMap, policyMap);
    }

    @Override
    @Transactional
    public void grantSelfRead(Long roleId, String permissionPid) {
        Long tenantId = currentTenant();
        requireWrite(tenantId, roleId);
        PermissionDTO permission = permissionService.findAllActive().stream()
                .filter(p -> permissionPid.equals(p.getPid()) && "model".equals(p.getResourceType())
                        && "read".equals(p.getAction()) && p.getResourceCode() != null
                        && ("model." + p.getResourceCode() + ".read").equals(p.getCode()))
                .findFirst().orElseThrow(() -> new RootUnCheckedException(BadParam, "Expected an active model read"));
        String resource = permission.getResourceCode();
        if (rolePermissionService.getPermissionIdsByRoleId(roleId).contains(permission.getId())
                || dataScopeService.getScopesByRole(tenantId, roleId).stream()
                        .anyMatch(s -> resource.equals(s.getResourceCode()) && "read".equals(s.getActionCode()))) {
            throw new RootUnCheckedException(BadParam, "Review the existing grant or scope before changing it");
        }
        rolePermissionService.assignPermissionsToRole(roleId, List.of(permission.getId()));
        dataScopeService.setScope(tenantId, roleId, resource, "read", "self", "MAX");
    }

    @Override
    @Transactional
    public void batchUpdateRolePermissions(Long roleId, List<PermissionGrantRequest> grants) {
        requireWrite(currentTenant(),roleId);
        if (grants == null || grants.isEmpty()) {
            return;
        }

        List<Long> toGrant = new ArrayList<>();
        List<Long> toRevoke = new ArrayList<>();

        for (PermissionGrantRequest grant : grants) {
            if (Boolean.TRUE.equals(grant.granted())) {
                toGrant.add(grant.permissionId());
            } else {
                toRevoke.add(grant.permissionId());
            }
        }

        if (!toGrant.isEmpty()) {
            rolePermissionService.assignPermissionsToRole(roleId, toGrant);
        }

        for (Long permissionId : toRevoke) {
            rolePermissionService.removePermission(roleId, permissionId);
        }

        log.info("Batch updated role permissions: roleId={}, granted={}, revoked={}",
            roleId, toGrant.size(), toRevoke.size());
    }

    @Override
    @Transactional
    public void applyDefaultScopeToCurrentGrants(Long tenantId, Long roleId, String scopeType) {
        requireWrite(tenantId,roleId);
        Set<Long> grantedIds = rolePermissionService.getPermissionIdsByRoleId(roleId);
        if (grantedIds.isEmpty()) {
            return;
        }
        // Materialize the scope onto each granted (resourceCode, actionCode). Reuses the already-loaded
        // active permission set (same source the matrix builds from).
        List<PermissionDTO> granted = permissionService.findAllActive().stream()
                .filter(p -> p.getId() != null && grantedIds.contains(p.getId()))
                .filter(this::hasRecordScopeMapping)
                .toList();
        for (PermissionDTO p : granted) {
            dataScopeService.setScope(tenantId, roleId, p.getResourceCode(), p.getAction(), scopeType, "MAX");
        }
        log.info("Applied default data scope '{}' to {} current grants: roleId={}", scopeType, granted.size(), roleId);
    }

    @Override
    @Transactional
    public void setRoleScope(Long tenantId, Long roleId, DataScopeUpdateRequest request) {
        requireWrite(tenantId,roleId);
        if(request==null || request.resourceCode()==null || request.resourceCode().isBlank()
                || request.actionCode()==null || request.actionCode().isBlank())
            throw new RootUnCheckedException(BadParam,"Invalid role action scope");
        Set<Long> granted=rolePermissionService.getPermissionIdsByRoleId(roleId);
        boolean mapped=permissionService.findAllActive().stream().anyMatch(permission->
                granted.contains(permission.getId()) && hasRecordScopeMapping(permission)
                && (request.resourceCode().equals(permission.getResourceCode()) && request.actionCode().equals(permission.getAction())
                    || permission.getExtension() != null
                    && permission.getExtension().get("domainModels") instanceof java.util.Map<?,?> models
                    && models.get(request.resourceCode()) instanceof java.util.List<?> actions
                    && actions.contains(request.actionCode())));
        if(!mapped) throw new RootUnCheckedException(BadParam,"Action scope requires a current mapped role permission");
        dataScopeService.setScope(tenantId,roleId,request.resourceCode(),request.actionCode(),request.scopeType(),request.mergeStrategy());
    }

    @Override
    @Transactional
    public void setDefaultRoleScope(Long tenantId,Long roleId,String scopeType) {
        requireWrite(tenantId,roleId);
        roles.setDefaultDataScopeType(roleId,scopeType);
        if(scopeType!=null) applyDefaultScopeToCurrentGrants(tenantId,roleId,scopeType);
    }

    private void requireWrite(Long tenantId, Long roleId) {
        if(tenantId==null || !Objects.equals(tenantId,currentTenant()))
            throw new org.springframework.security.access.AccessDeniedException("Role scope belongs to another tenant");
        authorizationWriteLock.mutate();
        authoringAccess.requireWrite();
        authoringAccess.requireTarget(roleId);
    }

    private Long currentTenant() {
        return com.auraboot.framework.application.tenant.MetaContext.exists()
                ?com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId():null;
    }

    // ========================================================================
    // Matrix Building
    // ========================================================================

    private PermissionMatrixDTO buildMatrix(List<PermissionDTO> allPermissions,
                                             Set<Long> grantedIds,
                                             Map<String, RoleDataScope> scopeMap,
                                             Map<Long, Map<String, Object>> policyMap) {
        // Build parent lookup: id -> PermissionDTO
        Map<Long, PermissionDTO> byId = new LinkedHashMap<>();
        for (PermissionDTO p : allPermissions) {
            byId.put(p.getId(), p);
        }

        // Separate into levels
        List<PermissionDTO> level1 = new ArrayList<>(); // modules
        List<PermissionDTO> level2 = new ArrayList<>(); // resources
        List<PermissionDTO> leaves = new ArrayList<>();  // actions (level 3+, or leaf nodes)

        for (PermissionDTO p : allPermissions) {
            Integer lvl = p.getLevel();
            if (lvl != null && lvl == 1) {
                level1.add(p);
            } else if (lvl != null && lvl == 2) {
                level2.add(p);
            } else {
                // level 3+ or null-level are potential leaf actions
                leaves.add(p);
            }
        }

        // If we have a clean hierarchy (level 1 + level 2 + leaves), use it
        if (!level1.isEmpty() && !level2.isEmpty()) {
            return buildHierarchicalMatrix(level1, level2, leaves, byId, grantedIds, scopeMap, policyMap);
        }

        // Fallback: group by resourceType + resourceCode
        return buildFlatMatrix(allPermissions, grantedIds, scopeMap, policyMap);
    }

    private PermissionMatrixDTO buildHierarchicalMatrix(
            List<PermissionDTO> modules,
            List<PermissionDTO> resources,
            List<PermissionDTO> actions,
            Map<Long, PermissionDTO> byId,
            Set<Long> grantedIds,
            Map<String, RoleDataScope> scopeMap,
            Map<Long, Map<String, Object>> policyMap) {

        // Group resources by parent (module) ID
        Map<Long, List<PermissionDTO>> resourcesByModule = resources.stream()
            .filter(r -> r.getParentId() != null)
            .collect(Collectors.groupingBy(PermissionDTO::getParentId, LinkedHashMap::new, Collectors.toList()));

        // Group actions by parent (resource) ID
        Map<Long, List<PermissionDTO>> actionsByResource = actions.stream()
            .filter(a -> a.getParentId() != null)
            .collect(Collectors.groupingBy(PermissionDTO::getParentId, LinkedHashMap::new, Collectors.toList()));

        List<PermissionMatrixModuleDTO> moduleDTOs = new ArrayList<>();
        Set<Long> attachedActionIds = new HashSet<>();

        for (PermissionDTO module : modules) {
            List<PermissionDTO> moduleResources = resourcesByModule.getOrDefault(module.getId(), Collections.emptyList());

            List<PermissionMatrixResourceDTO> resourceDTOs = new ArrayList<>();
            for (PermissionDTO resource : moduleResources) {
                List<PermissionDTO> resourceActions = actionsByResource.getOrDefault(resource.getId(), Collections.emptyList());
                resourceActions.stream()
                    .map(PermissionDTO::getId)
                    .filter(Objects::nonNull)
                    .forEach(attachedActionIds::add);
                List<PermissionMatrixActionDTO> actionDTOs = buildActionDTOs(resourceActions, grantedIds, scopeMap, policyMap);
                resourceDTOs.add(new PermissionMatrixResourceDTO(
                    resource.getResourceCode() != null ? resource.getResourceCode() : resource.getCode(),
                    resource.getName() != null ? resource.getName() : resource.getCode(),
                    actionDTOs
                ));
            }

            // Only include modules that have resources
            if (!resourceDTOs.isEmpty()) {
                String moduleCode = module.getCode() != null ? module.getCode() : "module-" + module.getId();
                moduleDTOs.add(new PermissionMatrixModuleDTO(
                    moduleCode,
                    module.getName() != null ? module.getName() : moduleCode,
                    resourceDTOs
                ));
            }
        }

        List<PermissionDTO> orphanActions = actions.stream()
            .filter(action -> action.getId() == null || !attachedActionIds.contains(action.getId()))
            .toList();
        moduleDTOs.addAll(buildFlatModules(orphanActions, grantedIds, scopeMap, policyMap));

        return new PermissionMatrixDTO(moduleDTOs);
    }

    private PermissionMatrixDTO buildFlatMatrix(List<PermissionDTO> allPermissions,
                                                 Set<Long> grantedIds,
                                                 Map<String, RoleDataScope> scopeMap,
                                                 Map<Long, Map<String, Object>> policyMap) {
        return new PermissionMatrixDTO(buildFlatModules(allPermissions, grantedIds, scopeMap, policyMap));
    }

    private List<PermissionMatrixModuleDTO> buildFlatModules(List<PermissionDTO> allPermissions,
                                                             Set<Long> grantedIds,
                                                             Map<String, RoleDataScope> scopeMap,
                                                             Map<Long, Map<String, Object>> policyMap) {
        if (allPermissions.isEmpty()) {
            return List.of();
        }

        // Group by resourceType as module, then by resourceCode as resource
        Map<String, Map<String, List<PermissionDTO>>> grouped = new LinkedHashMap<>();

        for (PermissionDTO p : allPermissions) {
            String moduleKey = p.getResourceType() != null ? p.getResourceType() : "other";
            String resourceKey = p.getResourceCode() != null ? p.getResourceCode() : "default";

            grouped
                .computeIfAbsent(moduleKey, k -> new LinkedHashMap<>())
                .computeIfAbsent(resourceKey, k -> new ArrayList<>())
                .add(p);
        }

        List<PermissionMatrixModuleDTO> moduleDTOs = new ArrayList<>();

        for (Map.Entry<String, Map<String, List<PermissionDTO>>> moduleEntry : grouped.entrySet()) {
            List<PermissionMatrixResourceDTO> resourceDTOs = new ArrayList<>();

            for (Map.Entry<String, List<PermissionDTO>> resourceEntry : moduleEntry.getValue().entrySet()) {
                List<PermissionMatrixActionDTO> actionDTOs = buildActionDTOs(resourceEntry.getValue(), grantedIds, scopeMap, policyMap);
                resourceDTOs.add(new PermissionMatrixResourceDTO(
                    resourceEntry.getKey(),
                    resourceEntry.getKey(),
                    actionDTOs
                ));
            }

            moduleDTOs.add(new PermissionMatrixModuleDTO(
                moduleEntry.getKey(),
                moduleEntry.getKey(),
                resourceDTOs
            ));
        }

        return moduleDTOs;
    }

    private List<PermissionMatrixActionDTO> buildActionDTOs(
            List<PermissionDTO> actions,
            Set<Long> grantedIds,
            Map<String, RoleDataScope> scopeMap,
            Map<Long, Map<String, Object>> policyMap) {

        // Sort: standard actions first in fixed order, custom actions alphabetically after
        List<PermissionDTO> sorted = new ArrayList<>(actions);
        sorted.sort((a, b) -> {
            String actionA = a.getAction();
            String actionB = b.getAction();
            // ImmutableCollections$ListN.indexOf(null) throws NPE, so guard against null action
            int idxA = actionA != null ? STANDARD_ACTION_ORDER.indexOf(actionA) : -1;
            int idxB = actionB != null ? STANDARD_ACTION_ORDER.indexOf(actionB) : -1;
            if (idxA >= 0 && idxB >= 0) return Integer.compare(idxA, idxB);
            if (idxA >= 0) return -1;
            if (idxB >= 0) return 1;
            return (actionA != null ? actionA : "").compareTo(actionB != null ? actionB : "");
        });

        return sorted.stream()
            .map(p -> {
                String resourceCode = p.getResourceCode() != null ? p.getResourceCode() : "";
                String actionCode = p.getAction() != null ? p.getAction() : "";
                RoleDataScope scope = hasRecordScopeMapping(p) ? scopeMap.get(resourceCode + ":" + actionCode) : null;

                // Policy schema from permission definition
                String policySchemaJson = serializePolicySchema(p.getPolicySchema());

                // Policy values: O(1) lookup from pre-fetched batch map
                Map<String, Object> policyValues = policyMap.get(p.getId());

                return new PermissionMatrixActionDTO(
                    p.getId(),
                    p.getPid(),
                    p.getCode() != null ? p.getCode() : "unknown",
                    actionCode.isEmpty() ? "unknown" : actionCode,
                    p.getName() != null ? p.getName() : (actionCode.isEmpty() ? p.getCode() : actionCode),
                    grantedIds.contains(p.getId()),
                    true,
                    scope != null ? scope.getScopeType() : null,
                    scope != null ? scope.getMergeStrategy() : null,
                    policySchemaJson,
                    policyValues,
                    p.getExtension()
                );
            })
            .toList();
    }

    /**
     * Serialize policy schema object to JSON string for DTO transport.
     */
    private String serializePolicySchema(Object policySchema) {
        if (policySchema == null) {
            return null;
        }
        if (policySchema instanceof String str) {
            return str.isBlank() ? null : str;
        }
        if (policySchema instanceof PGobject pgObject) {
            String value = pgObject.getValue();
            return value == null || value.isBlank() ? null : value;
        }
        if (policySchema instanceof Map<?, ?> map) {
            String wrappedJson = unwrapPgJsonWrapper(map);
            if (wrappedJson != null) {
                return wrappedJson;
            }
        }
        // CATCH: non-transactional, safe to handle — JSON serialization for DTO
        try {
            return objectMapper.writeValueAsString(policySchema);
        } catch (Exception e) {
            return null;
        }
    }

    private boolean hasRecordScopeMapping(PermissionDTO permission) {
        if (permission.getResourceCode() == null || permission.getAction() == null) {
            return false;
        }
        // Plugin import uses code + view as a generic registration fallback.
        // That pair grants entry access; it does not identify a record-scope consumer.
        return !("view".equals(permission.getAction())
                && permission.getResourceCode().equals(permission.getCode()));
    }

    private String unwrapPgJsonWrapper(Map<?, ?> map) {
        Object type = map.get("type");
        Object value = map.get("value");
        if (!(value instanceof String str) || str.isBlank()) {
            return null;
        }
        if (type instanceof String typeStr
                && ("jsonb".equalsIgnoreCase(typeStr) || "json".equalsIgnoreCase(typeStr))) {
            return str;
        }
        return null;
    }
}

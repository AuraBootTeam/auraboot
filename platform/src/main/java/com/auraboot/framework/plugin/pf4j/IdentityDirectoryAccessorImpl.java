package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor;
import com.auraboot.framework.rbac.entity.Role;
import com.auraboot.framework.permission.service.UserPermissionService;
import org.springframework.context.annotation.Lazy;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.auraboot.framework.rbac.mapper.UserRoleMapper;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.mapper.UserMapper;
import com.auraboot.framework.user.service.UserService;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import org.springframework.stereotype.Service;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/** Platform-owned adapter that keeps identity entities and mappers out of plugins. */
@Service
public class IdentityDirectoryAccessorImpl implements IdentityDirectoryAccessor {
    private final RoleMapper roleMapper;
    private final UserRoleMapper userRoleMapper;
    private final TenantMemberService tenantMemberService;
    private final UserMapper userMapper;
    private final UserService userService;
    private final UserPermissionService permissions;

    public IdentityDirectoryAccessorImpl(RoleMapper roleMapper, UserRoleMapper userRoleMapper,
                                         TenantMemberService tenantMemberService, UserMapper userMapper,
                                         UserService userService, @Lazy UserPermissionService permissions) {
        this.permissions = permissions;
        this.roleMapper = roleMapper;
        this.userRoleMapper = userRoleMapper;
        this.tenantMemberService = tenantMemberService;
        this.userMapper = userMapper;
        this.userService = userService;
    }

    @Override
    public boolean supportsStrictApprovalIdentity() { return true; }

    @Override
    public List<String> userPidsForRole(Long tenantId, String roleIdOrCode) {
        if (tenantId == null || roleIdOrCode == null || roleIdOrCode.isBlank()) return List.of();
        Long roleId;
        try {
            roleId = Long.parseLong(roleIdOrCode.trim());
        } catch (NumberFormatException ignored) {
            roleId = roleMapper.findIdByCode(tenantId, roleIdOrCode.trim());
        }
        if (roleId == null) return List.of();
        return userRoleMapper.findMemberIdsByRoleId(roleId).stream()
                .map(tenantMemberService::getById)
                .filter(Objects::nonNull)
                .map(TenantMember::getUserId)
                .filter(Objects::nonNull)
                .map(userMapper::findPidByUserId)
                .filter(Objects::nonNull)
                .distinct()
                .toList();
    }

    @Override
    public RoleUserPage pageEnabledRoleUsers(Long tenantId, String roleCode, String excludedUserPid,
                                            String query, List<String> selectedUserPids, int page, int size) {
        if (tenantId == null || !tenantId.equals(com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId())) {
            throw new IllegalStateException("Identity lookup requires the current tenant");
        }
        if (excludedUserPid == null || excludedUserPid.isBlank() || page < 1 || size < 1 || size > 50
                || selectedUserPids.size() > 50 || query.length() > 128) {
            throw new IllegalArgumentException("Invalid role directory page");
        }
        var result = userRoleMapper.pageEnabledRoleUsers(new Page<>(page, size),
                tenantId, roleCode, excludedUserPid, query, selectedUserPids);
        return new RoleUserPage(result.getRecords().stream()
                .map(row -> new UserIdentity(((Number) row.get("id")).longValue(), (String) row.get("pid"),
                        (String) row.get("username"), (String) row.get("displayName")))
                .toList(), result.getTotal());
    }

    @Override
    public List<String> roleCodes(Long tenantId, Long memberId, List<Long> roleIds) {
        if (tenantId == null) return List.of();
        Set<String> codes = new LinkedHashSet<>();
        if (memberId != null) addCodes(codes, roleMapper.findByMemberIdAndTenantId(memberId, tenantId));
        if (roleIds != null) {
            roleIds.stream().filter(Objects::nonNull)
                    .map(id -> roleMapper.findByTenantIdAndId(tenantId, id))
                    .filter(Objects::nonNull)
                    .map(Role::getCode)
                    .filter(code -> code != null && !code.isBlank())
                    .forEach(codes::add);
        }
        return List.copyOf(codes);
    }

    @Override
    public UserIdentity findUser(String idOrPid) {
        if (idOrPid == null || idOrPid.isBlank()) return null;
        User user;
        try {
            user = userService.findByUserId(Long.parseLong(idOrPid));
        } catch (NumberFormatException ignored) {
            user = userService.findByPid(idOrPid);
        }
        if (user == null) return null;
        String displayName = user.getNickName() != null ? user.getNickName() : user.getUserName();
        return new UserIdentity(user.getId(), user.getPid(), user.getUserName(), displayName);
    }

    @Override
    public UserIdentity findActiveTenantUser(Long tenantId, String idOrPid) {
        if (tenantId == null || !tenantId.equals(com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId())) {
            throw new IllegalStateException("Identity lookup requires the current tenant");
        }
        UserIdentity user = findUser(idOrPid);
        if (user == null) return null;
        TenantMember member = tenantMemberService.findByTenantIdAndUserId(tenantId, user.id());
        return member != null && tenantId.equals(member.getTenantId()) && user.id().equals(member.getUserId())
                && !Boolean.TRUE.equals(member.getDeletedFlag()) && "active".equalsIgnoreCase(member.getStatus()) ? user : null;
    }

    @Override
    public TenantUserIdentity findEnabledTenantMembership(Long tenantId, String userPid) {
        UserIdentity identity=findActiveTenantUser(tenantId,userPid);
        if(identity==null || !identity.pid().equals(userPid)) return null;
        User user=userMapper.selectById(identity.id());
        if(user==null || !user.isEnabled() || Boolean.TRUE.equals(user.getDeletedFlag())) return null;
        TenantMember member=tenantMemberService.findByTenantIdAndUserId(tenantId,identity.id());
        return member==null ? null : new TenantUserIdentity(identity,member.getPid(),member.getId());
    }

    @Override
    public boolean hasTenantPermission(Long tenantId, String userPid, String permissionCode) {
        if (tenantId == null || userPid == null || userPid.isBlank()
                || permissionCode == null || permissionCode.isBlank()) return false;
        TenantUserIdentity member = findEnabledTenantMembership(tenantId, userPid);
        return member != null && member.memberId() != null
                && permissions.hasPermission(tenantId, member.user().id(), member.memberId(), permissionCode);
    }

    @Override
    public List<String> userPidsForRolePid(Long tenantId, String rolePid) {
        if(!Objects.equals(tenantId,com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId()))
            throw new SecurityException("Strict role lookup requires the current tenant");
        return userRoleMapper.findEffectiveUserPidsByRolePid(tenantId,rolePid).stream()
            .filter(pid->findEnabledTenantMembership(tenantId,pid)!=null).distinct().sorted().toList();
    }

    private void addCodes(Set<String> target, List<Role> roles) {
        if (roles == null) return;
        roles.stream().map(Role::getCode).filter(code -> code != null && !code.isBlank()).forEach(target::add);
    }
}

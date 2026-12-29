package com.auraboot.framework.auth.service;

import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.UnSupportedException;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.stereotype.Service;

/**
 * ### 为什么 Spring Security 这样设计？
 * 1. 历史遗留 ：Spring Security 最初设计时（2003年），主要使用用户名登录
 * 2. 向后兼容 ：修改接口会破坏大量现有代码
 * 3. 通用性考虑 ： username 被当作一个通用的用户标识符概念
 * ### Spring Security 的文档说明
 * 官方文档中明确说明：
 * <p>
 * The username parameter does not actually have to be a username. It can be any user identifier that is unique in your system.
 */
@Service
public class UnifiedUserDetailsService implements UserDetailsService {

    @Autowired
    private UserService userService;

    public record Login(CustomUserDetails details, Long memberId, String status, java.util.List<Long> roles,
                        SessionSnapshotValidator.State session, Long defaultEnvironmentId) {}
    private record Version(Long tenant, Long user, Long member, int securityVersion, String bindings) {}

    // Only immutable persisted IDs are reused. The database proves the exact version on every hit.
    private final com.github.benmanes.caffeine.cache.Cache<Version, java.util.List<Long>> bindings =
            com.github.benmanes.caffeine.cache.Caffeine.newBuilder().maximumSize(4096)
                    .expireAfterAccess(java.time.Duration.ofMinutes(5)).build();

    private final PageLoginReads<LoginGeneration.Verified> pageReads = new PageLoginReads<>();
    @Autowired
    private LoginGeneration generations;

    public void beginPageReads(String pid, Long tenantId, String sid) {
        pageReads.begin(new PageLoginReads.Key(pid, tenantId, sid));
    }

    public Login loadTenantLogin(String pid, Long tenantId, String sid) {
        return loadTenantLogin(pid, tenantId, sid, false);
    }

    public Login loadTenantLogin(String pid, Long tenantId, String sid, boolean readOnlyRequest) {
        return loadTenantLogin(pid, tenantId, sid, readOnlyRequest, LoginGeneration.Scope.IDENTITY);
    }

    public Login loadTenantLogin(String pid, Long tenantId, String sid, boolean readOnlyRequest, LoginGeneration.Scope scope) {
        if (!(userService instanceof com.auraboot.framework.user.service.impl.UserServiceImpl users)) return null;
        java.util.function.Supplier<LoginGeneration.Verified> load = () -> generations == null
                ? new LoginGeneration.Verified(users.findLoginRow(pid, tenantId, sid), null, null)
                : generations.read(pid, tenantId, sid, () -> users.findLoginRow(pid, tenantId, sid), scope);
        var verified = readOnlyRequest && scope == LoginGeneration.Scope.IDENTITY
                ? pageReads.read(new PageLoginReads.Key(pid, tenantId, sid), load) : load.get();
        var row = verified.row();
        if (row == null) throw new UsernameNotFoundException("Unknown subject");
        var details = new CustomUserDetails(pid, null, row.userId(), row.pid(), null,
                Boolean.TRUE.equals(row.accountValid()), Boolean.TRUE.equals(row.unlocked()),
                Boolean.TRUE.equals(row.credentialsValid()), Boolean.TRUE.equals(row.enabled()));
        details.setSecurityVersion(row.securityVersion() == null ? 0 : row.securityVersion());
        details.setAccessStamp(verified.stamp());
        details.setShell(verified.shell());
        details.setProfile(new CustomUserDetails.Profile(row.name(), row.email(), row.mobile(), row.imgId()));
        var key = new Version(tenantId, row.userId(), row.memberId(), details.getSecurityVersion(), row.bindings());
        return new Login(details, row.memberId(), row.memberStatus(), bindings.get(key, version ->
                version.bindings() == null ? java.util.List.of() : java.util.Arrays.stream(version.bindings().split(","))
                        .map(Long::valueOf).distinct().toList()),
                sid == null ? null : new SessionSnapshotValidator.State(row.sessionId(), row.revoked(),
                        row.impersonationExpiresAt()), row.defaultEnvironmentId());
    }

    @Override
    public UserDetails loadUserByUsername(String identifier) throws UsernameNotFoundException {
        User user = findUserByIdentifier(identifier);

        if (user == null) {
            //tune 如何处理更优雅
            throw new UsernameNotFoundException("Invalid identifier: " + identifier);
        }

        return snapshot(identifier, user);
    }

    /** Load a fresh authentication snapshot using the stable JWT subject, without login aliases. */
    public CustomUserDetails loadUserByPid(String userPid) throws UsernameNotFoundException {
        User user = userPid == null || userPid.isBlank() ? null : userService.findByPid(userPid);
        if (user == null) {
            throw new UsernameNotFoundException("Invalid user PID: " + userPid);
        }
        CustomUserDetails details = snapshot(userPid, user);
        details.setProfile(CustomUserDetails.Profile.from(user));
        return details;
    }

    private CustomUserDetails snapshot(String identifier, User user) {
        CustomUserDetails details = new CustomUserDetails(
                identifier, user.getPassword(), user.getId(), user.getPid(), null,
                user.isAccountNonExpired(), user.isAccountNonLocked(),
                user.isCredentialsNonExpired(), user.isEnabled());
        details.setSecurityVersion(user.getSecurityVersion() == null ? 0 : user.getSecurityVersion());
        return details;
    }

    private User findUserByIdentifier(String identifier) {
        if (identifier == null || identifier.isBlank()) {
            return null;
        }
        String normalized = identifier.trim();

        User byEmail = userService.findByEmail(normalized);
        if (byEmail != null) {
            return byEmail;
        }

        if (normalized.matches("\\d{11}")) {
            throw new UnSupportedException(ResponseCode.SystemError);
//            return userService.findByPhone(identifier);
        }

        User byUserName = userService.findByUserName(normalized);
        if (byUserName != null) {
            return byUserName;
        }

        return userService.findByPid(normalized);
    }

    public UserDetails loadUserById(Long userId) throws UsernameNotFoundException {
        User user = userService.findByUserId(userId);
        if (user == null) {
            throw new UsernameNotFoundException("Invalid userId: " + userId);
        }
        return snapshot(user.getPid(), user);
    }

}

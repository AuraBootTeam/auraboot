package com.auraboot.framework.auth.dto;

import lombok.Data;
import lombok.ToString;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.userdetails.UserDetails;

import java.util.Collection;
import java.util.List;

@Data
@ToString(onlyExplicitlyIncluded = true)
public class CustomUserDetails implements UserDetails {
    private final String username;
    private final String password;
    @ToString.Include
    private final Long userId;
    @ToString.Include
    private final String userPid;
    private Long memberId;
    private int securityVersion;

    // A projection of the JWT lookup, never the password-bearing entity.
    // Do not serialize these fields into sessions or API payloads.
    @com.fasterxml.jackson.annotation.JsonIgnore
    private transient Profile profile;
    @com.fasterxml.jackson.annotation.JsonIgnore
    private transient com.auraboot.framework.auth.service.LoginGeneration.Stamp accessStamp;
    @com.fasterxml.jackson.annotation.JsonIgnore
    private transient com.auraboot.framework.auth.service.LoginGeneration.Shell shell;

    public record Profile(String name, String email, String mobile, String imgId) {
        public static Profile from(com.auraboot.framework.user.dao.entity.User user) {
            return new Profile(user.getNickName() != null ? user.getNickName() : user.getUserName(),
                    user.getEmail(), user.getMobile(), user.getImgId());
        }
    }

    private final Collection<? extends GrantedAuthority> authorities;
    private final boolean accountNonExpired;
    private final boolean accountNonLocked;
    private final boolean credentialsNonExpired;
    private final boolean enabled;

    public CustomUserDetails(
            String username,
            String password,
            Long userId,
            String userPid,
            Collection<? extends GrantedAuthority> authorities,
            boolean accountNonExpired,
            boolean accountNonLocked,
            boolean credentialsNonExpired,
            boolean enabled) {
        this.username = username;
        this.password = password;
        this.userId = userId;
        this.userPid = userPid;
        this.authorities = authorities == null ? List.of() : authorities;
        this.accountNonExpired = accountNonExpired;
        this.accountNonLocked = accountNonLocked;
        this.credentialsNonExpired = credentialsNonExpired;
        this.enabled = enabled;
    }


}
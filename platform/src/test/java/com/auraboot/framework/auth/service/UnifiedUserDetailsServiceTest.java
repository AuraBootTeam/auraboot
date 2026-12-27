package com.auraboot.framework.auth.service;

import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.exception.UnSupportedException;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.service.UserService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class UnifiedUserDetailsServiceTest {

    @Mock
    private UserService userService;

    @InjectMocks
    private UnifiedUserDetailsService service;

    private User user;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(service, "userService", userService);
        user = new User();
        user.setId(42L);
        user.setPid("user-pid-42");
        user.setPassword("encoded-pw");
    }

    @Test
    void freshVersionAndBindingProofInvalidateRoleReuseWithoutCachingCredentials() {
        var users = mock(com.auraboot.framework.user.service.impl.UserServiceImpl.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "userService", users);
        when(users.findLoginRow("subject", 1L, "sid")).thenReturn(
                loginRow(2, "9,11,9", true), loginRow(2, "9,11,9", true),
                loginRow(2, "11", true), loginRow(3, null, false));
        var first = service.loadTenantLogin("subject", 1L, "sid");
        var same = service.loadTenantLogin("subject", 1L, "sid");
        assertThat(same.roles()).isSameAs(first.roles()).containsExactly(9L, 11L);
        assertThat(same.details()).isNotSameAs(first.details());
        assertThat(same.details().getPassword()).isNull();
        assertThat(service.loadTenantLogin("subject", 1L, "sid").roles()).containsExactly(11L);
        var revoked = service.loadTenantLogin("subject", 1L, "sid");
        assertThat(revoked.roles()).isEmpty();
        assertThat(revoked.details().getSecurityVersion()).isEqualTo(3);
        assertThat(revoked.details().isEnabled()).isFalse();
        verify(users, times(4)).findLoginRow("subject", 1L, "sid");
    }

    private com.auraboot.framework.user.mapper.UserMapper.LoginRow loginRow(int version, String roles, boolean enabled) {
        return new com.auraboot.framework.user.mapper.UserMapper.LoginRow(42L, "subject", "Display",
                null, null, null, enabled, true, true, true, version, 7L, "active", roles, 8L, false, null, 9L);
    }

    @Test
    void loadUserByUsername_emailIdentifier_resolvesViaEmail() {
        when(userService.findByEmail("foo@bar.com")).thenReturn(user);

        UserDetails details = service.loadUserByUsername("foo@bar.com");

        assertThat(details).isInstanceOf(CustomUserDetails.class);
        CustomUserDetails cud = (CustomUserDetails) details;
        assertThat(cud.getUsername()).isEqualTo("foo@bar.com");
        assertThat(cud.getUserId()).isEqualTo(42L);
        assertThat(cud.getUserPid()).isEqualTo("user-pid-42");
    }

    @Test
    void loadUserByUsername_pidIdentifier_resolvesViaPid() {
        when(userService.findByPid("user-pid-42")).thenReturn(user);

        UserDetails details = service.loadUserByUsername("user-pid-42");

        assertThat(details.getUsername()).isEqualTo("user-pid-42");
    }

    @Test
    void loadUserByUsername_userNameIdentifier_resolvesViaUserNameBeforePid() {
        when(userService.findByUserName("吴书生")).thenReturn(user);

        UserDetails details = service.loadUserByUsername("吴书生");

        assertThat(details.getUsername()).isEqualTo("吴书生");
    }

    @Test
    void loadUserByUsername_phoneIdentifier_throwsUnsupported() {
        assertThatThrownBy(() -> service.loadUserByUsername("13800138000"))
                .isInstanceOf(UnSupportedException.class);
    }

    @Test
    void loadUserByUsername_userNotFound_throws() {
        when(userService.findByEmail("missing@x.com")).thenReturn(null);
        assertThatThrownBy(() -> service.loadUserByUsername("missing@x.com"))
                .isInstanceOf(UsernameNotFoundException.class);
    }

    @Test
    void jwtPidLookupReadsOnceAndNeverResolvesAliases() {
        user.setSecurityVersion(3);
        when(userService.findByPid(user.getPid())).thenReturn(user);

        CustomUserDetails details = service.loadUserByPid(user.getPid());

        assertThat(details.getUserPid()).isEqualTo(user.getPid());
        assertThat(details.getSecurityVersion()).isEqualTo(3);
        verify(userService).findByPid(user.getPid());
        verifyNoMoreInteractions(userService);
    }

    @Test
    void pidSnapshotsObserveChangedSecurityStateOnTheNextRequest() {
        when(userService.findByPid(user.getPid())).thenReturn(user);
        CustomUserDetails first = service.loadUserByPid(user.getPid());
        user.setEnabled(false);
        user.setSecurityVersion(2);
        CustomUserDetails next = service.loadUserByPid(user.getPid());

        assertThat(first.isEnabled()).isTrue();
        assertThat(first.getSecurityVersion()).isZero();
        assertThat(next.isEnabled()).isFalse();
        assertThat(next.getSecurityVersion()).isEqualTo(2);
        verify(userService, times(2)).findByPid(user.getPid());
        verifyNoMoreInteractions(userService);
    }

    @Test
    void missingPidFailsClosedWithoutAnAliasFallback() {
        assertThatThrownBy(() -> service.loadUserByPid("missing"))
                .isInstanceOf(UsernameNotFoundException.class);
        verify(userService).findByPid("missing");
        verifyNoMoreInteractions(userService);
        assertThatThrownBy(() -> service.loadUserByPid(" "))
                .isInstanceOf(UsernameNotFoundException.class);
        verifyNoMoreInteractions(userService);
    }

    @Test
    void loadUserById_existingUser_returnsDetails() {
        when(userService.findByUserId(42L)).thenReturn(user);
        UserDetails details = service.loadUserById(42L);
        assertThat(details.getUsername()).isEqualTo("user-pid-42");
        assertThat(((CustomUserDetails) details).getUserId()).isEqualTo(42L);
    }

    @Test
    void loadUserById_missingUser_throws() {
        when(userService.findByUserId(99L)).thenReturn(null);
        assertThatThrownBy(() -> service.loadUserById(99L))
                .isInstanceOf(UsernameNotFoundException.class);
    }
}

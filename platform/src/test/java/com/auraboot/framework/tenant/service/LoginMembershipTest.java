package com.auraboot.framework.tenant.service;

import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper.LoginRole;
import com.auraboot.framework.tenant.service.impl.TenantMemberServiceImpl;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import java.util.List;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class LoginMembershipTest {
    @Test void readsCurrentMembershipIncludingNoRolesAndRejectsAmbiguousMembership() {
        var mapper = mock(TenantMemberMapper.class);
        var service = new TenantMemberServiceImpl();
        ReflectionTestUtils.setField(service, "tenantMemberMapper", mapper);
        when(mapper.findLoginRoles(5L, 10L))
                .thenReturn(List.of(new LoginRole(2L, "active", 9L), new LoginRole(2L, "active", 7L)))
                .thenReturn(List.of(new LoginRole(2L, "active", null)))
                .thenReturn(List.of(new LoginRole(2L, "inactive", null)))
                .thenReturn(List.of(new LoginRole(2L, "active", null), new LoginRole(3L, "active", null)))
                .thenReturn(List.of());
        assertThat(service.readAuthenticationMembership(5L, 10L).roleIds()).containsExactly(9L, 7L);
        assertThat(service.readAuthenticationMembership(5L, 10L).roleIds()).isEmpty();
        assertThat(service.readAuthenticationMembership(5L, 10L).member().getStatus()).isEqualTo("inactive");
        assertThat(service.readAuthenticationMembership(5L, 10L)).isNull();
        assertThat(service.readAuthenticationMembership(5L, 10L)).isNull();
    }
}

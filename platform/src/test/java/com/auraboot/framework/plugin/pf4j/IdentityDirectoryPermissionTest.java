package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor.TenantUserIdentity;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor.UserIdentity;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class IdentityDirectoryPermissionTest {
    @Test
    void usesEnabledRecipientMembershipRatherThanCaller() {
        var permissions = mock(UserPermissionService.class);
        var directory = spy(new IdentityDirectoryAccessorImpl(null, null, null, null, null, permissions));
        var member = new TenantUserIdentity(new UserIdentity(7L, "u", "user", "User"), "m", 42L);
        doReturn(member).when(directory).findEnabledTenantMembership(1L, "u");
        doReturn(null).when(directory).findEnabledTenantMembership(2L, "u");
        when(permissions.hasPermission(1L, 7L, 42L, "pick")).thenReturn(true);
        assertFalse(directory.hasTenantPermission(2L, "u", "pick"));
        assertFalse(directory.hasTenantPermission(1L, "", "pick"));
        verifyNoInteractions(permissions);
        assertTrue(directory.hasTenantPermission(1L, "u", "pick"));
        assertFalse(directory.hasTenantPermission(1L, "u", "putaway"));
    }
}

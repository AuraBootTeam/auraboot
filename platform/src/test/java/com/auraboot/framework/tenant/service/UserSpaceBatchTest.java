package com.auraboot.framework.tenant.service;

import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper.SpaceRole;
import com.auraboot.framework.saas.config.service.SystemModeService;
import com.auraboot.framework.tenant.dao.mapper.TenantMemberMapper;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class UserSpaceBatchTest {
    @ParameterizedTest
    @ValueSource(ints = {1, 2, 10, 50})
    void batchesAndPairsMemberships(int size) {
        var members = mock(TenantMemberMapper.class);
        var mode = mock(SystemModeService.class);
        var service = new UserSpaceService(members, mode);
        var rows = new ArrayList<SpaceRole>();
        for (long i = 1; i <= size; i++) {
            var row = new SpaceRole(i + 100, i, i == 2 ? "System" : "tenant" + i, null,
                    i == 2 ? "platform_admin" : i == 3 ? null : "user" + i, i == 2);
            rows.add(row);
            rows.add(row);
        }
        when(members.findSpaceRoles(99L)).thenReturn(rows);
        var spaces = service.listForUser(99L);
        assertThat(spaces).hasSize(size);
        assertThat(spaces.getFirst().getRoleCodes()).containsExactly("user1");
        assertThat(spaces.getFirst().isDefault()).isTrue();
        if (size >= 3) assertThat(spaces.get(2).getRoleCodes()).isEmpty();
        verify(members).findSpaceRoles(99L);
        when(mode.isSingleTenant()).thenReturn(true);
        when(mode.getDefaultTenantId()).thenReturn(1L);
        assertThat(service.listForUser(99L)).hasSize(Math.min(2, size));
    }
}

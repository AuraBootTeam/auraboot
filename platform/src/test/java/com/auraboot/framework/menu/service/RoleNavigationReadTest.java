package com.auraboot.framework.menu.service;

import com.auraboot.framework.application.tenant.ApplicationCatalogPolicy;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.menu.mapper.MenuMapper;
import com.auraboot.framework.menu.mapper.MenuMapper.RoleSelection;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class RoleNavigationReadTest {
    @Mock com.auraboot.framework.permission.service.impl.PermissionSnapshotCache snapshots;
    @Mock MenuMapper mapper;

    @Test void freshRolesAreReadEvenWhenThePreviousSelectionWasVisible() {
        try {
            com.auraboot.framework.application.tenant.MetaContext.setContext(9L, 42L, "actor", "test");
            com.auraboot.framework.application.tenant.MetaContext.setMemberId(5L);
            when(mapper.findActorRoles(eq(9L), eq(5L), eq(42L), any()))
                    .thenReturn(List.of(new MenuMapper.ActorRole(1L, true))).thenReturn(List.of());
            when(mapper.findRoleSelections(9L, Set.of(1L))).thenReturn(List.of(new RoleSelection(1L, "chosen")));
            assertThat(navigation.visibleForCurrentActor(List.of())).containsExactly("chosen");
            assertThat(navigation.visibleForCurrentActor(List.of())).isEmpty();
        } finally {
            com.auraboot.framework.application.tenant.MetaContext.clear();
        }
    }
    @Mock ApplicationCatalogPolicy policy;
    @InjectMocks RoleNavigationService navigation;

    @Test
    void noRolesAndExplicitEmptySelectionsNeverFallBackToImplicitGrants() {
        assertThat(navigation.visibleEntries(9L, Set.of(), null, List.of())).isEmpty();
        verifyNoInteractions(mapper);
        var roles = Set.of(1L, 2L);
        when(mapper.findRoleSelections(9L, roles)).thenReturn(List.of(
                new RoleSelection(1L, null), new RoleSelection(2L, "chosen")));
        assertThat(navigation.visibleEntries(9L, roles, 1L, List.of(leaf(3L, "implicit", null))))
                .containsExactly("chosen");
        verify(mapper).findRoleSelections(9L, roles);
        verifyNoMoreInteractions(mapper, policy);
    }

    @Test
    void mixedRolesRetainBaselineButNeverUseExplicitRoleGrantsForLegacyMenus() {
        var roles = Set.of(1L, 2L, 3L, 4L);
        when(mapper.findRoleSelections(9L, roles)).thenReturn(List.of(
                new RoleSelection(1L, null), new RoleSelection(2L, "chosen")));
        var legacy = Set.of(1L, 3L, 4L);
        when(mapper.findLegacyNavigationCodes(9L, legacy)).thenReturn(Set.of("member", "read"));
        var scope = mock(ApplicationCatalogPolicy.Scope.class);
        when(policy.read(9L)).thenReturn(scope);
        when(scope.active()).thenReturn(true);
        Menu directory = leaf(5L, "directory", "forbidden");
        directory.setType(0);
        Menu child = leaf(6L, "child", null);
        child.setParentId(5L);
        var menus = List.of(directory, child, leaf(7L, "granted", "read"),
                leaf(8L, "baseline", "member"), leaf(9L, "hidden", "explicit-only"));
        assertThat(navigation.visibleEntries(9L, roles, 1L, menus))
                .containsExactlyInAnyOrder("chosen", "granted", "baseline");
        verify(mapper).findRoleSelections(9L, roles);
        verify(mapper).findLegacyNavigationCodes(9L, legacy);
        verifyNoMoreInteractions(mapper);
    }

    private static Menu leaf(long id, String pid, String code) {
        var menu = new Menu();
        menu.setId(id);
        menu.setPid(pid);
        menu.setType(1);
        menu.setPermissionCode(code);
        return menu;
    }
}

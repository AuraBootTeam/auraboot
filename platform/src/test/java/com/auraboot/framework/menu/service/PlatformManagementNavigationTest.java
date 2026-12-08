package com.auraboot.framework.menu.service;

import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.tenant.dto.UserSpaceDTO;
import com.auraboot.framework.tenant.service.UserSpaceService;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class PlatformManagementNavigationTest {
    private final UserSpaceService spaces = mock(UserSpaceService.class);
    private final PlatformManagementNavigation navigation = new PlatformManagementNavigation(spaces);

    @Test
    void addsConsoleToExistingSystemDirectoryAndKeepsItsBusinessEntries() {
        when(spaces.listForUser(7L)).thenReturn(List.of(space("platform", "platform_admin")));
        var system = new Menu();
        system.setCode("system_management");
        var openPlatform = new Menu();
        openPlatform.setCode("open_platform_entry");
        system.setChildren(List.of(openPlatform));

        var roots = navigation.append(List.of(system), 7L, 9L);

        assertThat(roots).containsExactly(system);
        assertThat(system.getChildren()).hasSize(2);
        assertThat(system.getChildren().getFirst()).isSameAs(openPlatform);
        var console = system.getChildren().getLast();
        assertThat(console.getPath()).isEqualTo("/platform/plugins");
        assertThat(console.getExtension().get("navigationOpening")).isEqualTo("platform");
    }

    @Test
    void platformAdministratorCanSwitchEvenWithoutBusinessSystemMenus() {
        when(spaces.listForUser(7L)).thenReturn(List.of(space("platform", "platform_admin")));
        var system = navigation.append(List.of(), 7L, 9L).getFirst();
        assertThat(system.getCode()).isEqualTo("system_management");
        assertThat(system.getChildren()).extracting(Menu::getPath).containsExactly("/platform/plugins");
    }

    @Test
    void otherRolesDoNotAddSystemEntries() {
        when(spaces.listForUser(7L)).thenReturn(List.of(space("business", "tenant_admin"), space("platform", "viewer")));
        assertThat(navigation.append(List.of(), 7L, 9L)).isEmpty();
    }

    @Test
    void tenantSelectionStageDoesNotAddConsole() {
        assertThat(navigation.append(List.of(), 7L, null)).isEmpty();
        verifyNoInteractions(spaces);
    }

    private UserSpaceDTO space(String type, String role) {
        return UserSpaceDTO.builder().spaceType(type).roleCodes(List.of(role)).build();
    }
}

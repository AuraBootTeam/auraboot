package com.auraboot.framework.menu.service;

import com.auraboot.framework.menu.mapper.MenuMapper;
import org.junit.jupiter.api.Test;
import java.util.List;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class PlatformManagementNavigationTest {
    private final MenuMapper mapper=mock(MenuMapper.class);
    private final PlatformManagementNavigation navigation=new PlatformManagementNavigation(mapper);
    @Test void nonPlatformMemberGetsOnlyOpenPlatformAndNoSpaceSwitch() {
        when(mapper.hasPlatformConsoleEntry(7L)).thenReturn(false);
        var group=navigation.append(List.of(),7L,9L).getFirst();
        assertThat(group.getI18nKey()).isEqualTo("sidebar.platformManagement");
        assertThat(group.getChildren()).hasSize(1);
        assertThat(group.getChildren().getFirst().getChildren()).extracting(item->item.getPath())
                .containsExactly("/settings/api-docs?view=applications","/settings/api-docs?view=webhooks");
    }
    @Test void platformRoleGetsAnExplicitPostSwitchNavigationMarker() {
        when(mapper.hasPlatformConsoleEntry(7L)).thenReturn(true);
        var children=navigation.append(List.of(),7L,9L).getFirst().getChildren();
        assertThat(children).hasSize(2);
        assertThat(children.getFirst().getPath()).isEqualTo("/platform/plugins");
        assertThat(children.getFirst().getExtension().get("navigationOpening")).isEqualTo("platform");
    }
    @Test void aSystemSpaceWithoutPlatformRoleDoesNotGrantConsoleAccess() {
        when(mapper.hasPlatformConsoleEntry(7L)).thenReturn(false);
        assertThat(navigation.append(List.of(),7L,9L).getFirst().getChildren()).hasSize(1);
    }
    @Test void tenantSelectionStageHasNoPlatformNavigation() {
        assertThat(navigation.append(List.of(),7L,null)).isEmpty();verifyNoInteractions(mapper);
    }
}

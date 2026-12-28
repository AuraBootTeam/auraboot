package com.auraboot.framework.menu.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.i18n.service.I18nService;
import com.auraboot.framework.inbox.service.InboxService;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.menu.service.MenuService;
import com.auraboot.framework.tenant.service.UserSpaceService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.mock.web.MockHttpServletResponse;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class PageInitializationTest {
    @Mock MenuService menuService;
    @Mock UserSpaceService spaces;
    @Mock I18nService messages;
    @Mock InboxService inbox;
    @Mock com.auraboot.framework.permission.service.UserPermissionService userPermissions;
    @Mock com.auraboot.framework.dashboard.service.DashboardService dashboards;
    @Mock com.auraboot.framework.dashboard.service.WorkbenchStatsService statistics;
    @Mock com.auraboot.framework.engagement.service.UserEngagementService engagements;
    @org.mockito.Spy com.auraboot.framework.menu.service.ShellReads shellReads = new com.auraboot.framework.menu.service.ShellReads();
    @InjectMocks MenuController controller;

    @AfterEach void clear() { MetaContext.clear(); }

    @Test void dictionaryHitStillChecksNavigationAndReloadReplacesTag() {
        MetaContext.setContext(8L, 42L, "user", "test");
        Map<String, Object> first = Map.of("name", "A");
        Map<String, Object> next = Map.of("name", "B");
        when(messages.getI18nData("zh-CN")).thenReturn(first).thenReturn(first).thenReturn(next);
        var response = new MockHttpServletResponse();
        var tag = controller.initializePage(42L, "zh-CN", "/p/order", null, response).getData().messageTag();
        assertThat(tag).isNotBlank();
        var hit = controller.initializePage(42L, "zh-CN", "/p/order", tag, response).getData();
        assertThat(hit.messages()).isNull();
        assertThat(hit.messageTag()).isEqualTo(tag);
        var reload = controller.initializePage(42L, "zh-CN", "/p/order", tag, response).getData();
        assertThat(reload.messages()).isEqualTo(next);
        assertThat(reload.messageTag()).isNotEqualTo(tag);
        verify(menuService, times(3)).getByPath(8L, "/p/order");
        verify(menuService, times(3)).getCurrentNavigation();
    }

    @Test void keepsPathDenialAndZeroCountWhenOptionalSpaceReadFails() {
        MetaContext.setContext(8L, 42L, "user", "test");
        var menu = new Menu();
        menu.setPermissionCode("order.read");
        when(menuService.getByPath(8L, "/p/order")).thenReturn(menu);
        when(menuService.getCurrentNavigation()).thenReturn(new MenuService.CurrentNavigation(null, List.of()));
        when(spaces.listForUser(42L)).thenThrow(new IllegalStateException());
        when(messages.getI18nData("zh-CN")).thenReturn(Map.of("test", "OK"));
        var response = new MockHttpServletResponse();
        var data = controller.initializePage(42L, "zh-CN", "/p/order", null, response).getData();
        assertThat(response.getHeader("Cache-Control")).contains("no-store");
        assertThat(data.spaces()).isNull();
        assertThat(data.messages()).containsEntry("test", "OK");
        assertThat(data.allowed()).isFalse();
        assertThat(data.pendingCount()).isZero();
        verify(menuService).hasMenuPermission(42L, "order.read", 8L);
        verify(inbox).getPendingCount(42L, 8L);
    }

    @Test void homeDoesNotLookUpAPathOrSwallowNavigationFailures() {
        MetaContext.setContext(8L, 42L, "user", "test");
        when(menuService.getCurrentNavigation()).thenThrow(new IllegalStateException());
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                controller.initializePage(42L, "zh-CN", null, null, new MockHttpServletResponse()))
                .isInstanceOf(IllegalStateException.class);
        // Spaces supply platform-entry facts to navigation before the mandatory check.
        var order = org.mockito.Mockito.inOrder(spaces, menuService);
        order.verify(spaces).listForUser(42L);
        order.verify(menuService).getCurrentNavigation();
        verifyNoMoreInteractions(inbox, spaces, messages);
        verify(menuService, never()).getByPath(any(), any());
    }

    @Test void landingChecksLivePermissionBeforeReadingOrProvisioningAWorkbench() {
        MetaContext.setContext(8L, 42L, "user", "test");
        var response = new MockHttpServletResponse();
        var navigation = new MenuService.CurrentNavigation(null, List.of());
        when(menuService.getCurrentNavigation()).thenReturn(navigation);
        when(userPermissions.hasPermission(42L, "dashboard.read")).thenReturn(false, true, false);
        var first = controller.initializeLanding(42L, "zh-CN", "prior", response).getData();
        assertThat(response.getHeader("Cache-Control")).contains("no-store");
        assertThat(first.shell().navigation()).isSameAs(navigation);
        assertThat(first).isEqualTo(new MenuController.HomeInitialization(first.shell(), null, null, null, null, first.shell().messageTag()));
        verifyNoInteractions(dashboards, statistics, engagements);

        var dashboard = mock(com.auraboot.framework.dashboard.dto.DashboardDTO.class);
        when(dashboards.existingHomeWorkbench()).thenReturn(dashboard);
        assertThat(controller.initializeLanding(42L, "zh-CN", null, response).getData().dashboard()).isSameAs(dashboard);
        assertThat(controller.initializeLanding(42L, "zh-CN", null, response).getData().dashboard()).isNull();
        verify(dashboards).existingHomeWorkbench();
        verifyNoMoreInteractions(dashboards, statistics, engagements);
    }

    @Test void landingRejectsMismatchedActorAndInvalidLocaleBeforeReadingPermissions() {
        MetaContext.setContext(8L, 42L, "user", "test");
        var response = new MockHttpServletResponse();
        assertThat(controller.initializeLanding(43L, "zh-CN", null, response).getData()).isNull();
        assertThat(controller.initializeLanding(42L, "bad locale", null, response).getData()).isNull();
        verifyNoInteractions(userPermissions, menuService, dashboards, statistics, engagements);
    }

    @Test void homeRequiresDashboardPermissionAndRejectsMismatchedActor() throws Exception {
        var permission = MenuController.class.getMethod("initializeHome", Long.class, String.class, String.class,
                jakarta.servlet.http.HttpServletResponse.class)
                .getAnnotation(com.auraboot.framework.permission.annotation.RequirePermission.class);
        assertThat(permission.value()).isEqualTo(com.auraboot.framework.permission.constants.MetaPermission.DASHBOARD_READ);
        MetaContext.setContext(8L, 42L, "user", "test");
        var response = new MockHttpServletResponse();
        assertThat(controller.initializeHome(43L, "zh-CN", null, response).getData()).isNull();
        assertThat(response.getHeader("Cache-Control")).contains("no-store");
        verifyNoMoreInteractions(inbox, spaces, messages, menuService);
    }
}

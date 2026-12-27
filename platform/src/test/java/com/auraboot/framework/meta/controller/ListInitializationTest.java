package com.auraboot.framework.meta.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.view.service.SavedViewService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.test.util.ReflectionTestUtils;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ListInitializationTest {
    @AfterEach void clear() { MetaContext.clear(); }

    @Test void bothPermissionsRequiredBeforeSettingsAreLoaded() throws Exception {
        var method = DynamicController.class.getMethod("initializeModelList", String.class, String.class,
                boolean.class, jakarta.servlet.http.HttpServletResponse.class);
        assertThat(method.getAnnotation(RequirePermission.class).value()).isEqualTo("model.{pageKey}.read");
        var controller = new DynamicController();
        var permissions = mock(UserPermissionService.class);
        var views = mock(SavedViewService.class);
        ReflectionTestUtils.setField(controller, "userPermissionService", permissions);
        ReflectionTestUtils.setField(controller, "savedViews", views);
        MetaContext.setContext(8L, 42L, "user", "test");
        var response = new MockHttpServletResponse();
        assertThatThrownBy(() -> controller.initializeModelList("orders", "orders_list", true, response))
                .isInstanceOf(AccessDeniedException.class);
        verify(permissions).hasPermission(42L, MetaPermission.VIEW_READ);
        verifyNoInteractions(views);
        assertThat(response.getHeader("Cache-Control")).contains("no-store");
    }

    @Test
    void pageAccessCannotGrantModelOrViewAccess() {
        var controller = new DynamicController();
        var permissions = mock(UserPermissionService.class);
        var pages = mock(com.auraboot.framework.meta.cache.RuntimePageDefinitions.class);
        var page = new com.auraboot.framework.meta.dto.PageSchemaDTO();
        page.setPageKey("orders_list");
        page.setKind("list");
        page.setModelCode("orders");
        var request = new org.springframework.mock.web.MockHttpServletRequest();
        request.setParameter("firstPage", "true");
        org.mockito.Mockito.when(pages.project("orders_list", request)).thenReturn(page);
        ReflectionTestUtils.setField(controller, "userPermissionService", permissions);
        ReflectionTestUtils.setField(controller, "runtimePages", pages);
        MetaContext.setContext(8L, 42L, "user", "test");
        for (boolean modelAccess : new boolean[]{false, true}) {
            org.mockito.Mockito.when(permissions.hasPermission(42L, "model.orders.read")).thenReturn(modelAccess);
            var response = new MockHttpServletResponse();
            var result = controller.initializePageList("orders_list", request, response).getData();
            assertThat(result.page()).isSameAs(page);
            assertThat(result.settings()).isNull();
            assertThat(result.initialRows()).isNull();
            assertThat(result.dictionaries()).isEmpty();
            assertThat(response.getHeader("Cache-Control")).contains("no-store");
        }
        verify(permissions).hasPermission(42L, MetaPermission.VIEW_READ);
    }

    @Test
    void formOnlyIncludesAuthorizedModelMetadataAndNeverLoadsViewsOrRows() {
        var controller = spy(new DynamicController());
        var permissions = mock(UserPermissionService.class);
        var pages = mock(com.auraboot.framework.meta.cache.RuntimePageDefinitions.class);
        var page = new com.auraboot.framework.meta.dto.PageSchemaDTO();
        page.setPageKey("custom_form");
        page.setKind("form");
        page.setModelCode("orders");
        var request = new org.springframework.mock.web.MockHttpServletRequest();
        request.setParameter("firstPage", "true");
        when(pages.project("custom_form", request)).thenReturn(page);
        ReflectionTestUtils.setField(controller, "userPermissionService", permissions);
        ReflectionTestUtils.setField(controller, "runtimePages", pages);
        MetaContext.setContext(8L, 42L, "user", "test");
        var response = new MockHttpServletResponse();
        assertThat(controller.initializePageList("custom_form", request, response).getData().settings()).isNull();
        verify(controller, never()).getListMetadata(anyString());
        var metadata = new DynamicController.ListMetadata(java.util.List.of(),
                com.fasterxml.jackson.databind.node.TextNode.valueOf("DISABLED"));
        doReturn(com.auraboot.framework.common.dto.ApiResponse.success(metadata)).when(controller).getListMetadata("orders");
        when(permissions.hasPermission(42L, "model.orders.read")).thenReturn(true);
        var result = controller.initializePageList("custom_form", request, response).getData();
        assertThat(result.settings().metadata()).isSameAs(metadata);
        assertThat(result.settings().views()).isNull();
        assertThat(result.initialRows()).isNull();
        assertThat(response.getHeader("Cache-Control")).contains("no-store");
        verify(permissions, never()).hasPermission(42L, MetaPermission.VIEW_READ);
    }
}

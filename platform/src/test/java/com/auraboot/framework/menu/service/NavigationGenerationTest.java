package com.auraboot.framework.menu.service;

import com.auraboot.framework.application.tenant.ApplicationCatalogPolicy;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.menu.entity.Menu;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import com.auraboot.framework.meta.entity.payload.ExtensionBean;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import static org.mockito.Mockito.*;
import static org.assertj.core.api.Assertions.assertThat;

class NavigationGenerationTest {
    @AfterEach void clear() { MetaContext.clear(); }

    @Test void generationsAreTenantAndEnvironmentScopedAndTreesDoNotEscape() {
        var policy = mock(ApplicationCatalogPolicy.class);
        var scope = mock(ApplicationCatalogPolicy.Scope.class);
        when(policy.read(anyLong())).thenReturn(scope);
        when(scope.menus(anyList())).thenAnswer(call -> call.getArgument(0));
        var revisions = mock(MetadataRevisionMapper.class);
        when(revisions.current(1L, "navigation")).thenReturn(7L, 7L, 8L, 8L);
        when(revisions.current(2L, "navigation")).thenReturn(8L);
        var service = spy(new NavigationConfigurationService(null, null, new ObjectMapper(), null,
                null, null, null, null, policy));
        ReflectionTestUtils.setField(service, "revisions", revisions);
        doAnswer(call -> {
            Menu menu = new Menu();
            menu.setName("original");
            menu.setExtension(new ExtensionBean());
            menu.getExtension().setDynamicProperty("key", "value");
            return List.of(menu);
        }).when(service).allEffectiveMenus(anyLong());
        var first = service.effectiveMenus(1L).getFirst();
        first.setName("mutated");
        first.getExtension().setDynamicProperty("key", "changed");
        first.setChildren(List.of(new Menu()));
        var second = service.effectiveMenus(1L).getFirst();
        assertThat(second.getName()).isEqualTo("original");
        assertThat(second.getChildren()).isNullOrEmpty();
        assertThat(second.getExtension().get("key")).isEqualTo("value");
        verify(service).allEffectiveMenus(1L);
        service.effectiveMenus(1L);
        MetaContext.setEnvironmentId(7L);
        service.effectiveMenus(1L);
        service.effectiveMenus(2L);
        verify(service, times(3)).allEffectiveMenus(1L);
        verify(service).allEffectiveMenus(2L);
        verify(scope, times(5)).menus(anyList());
    }
}

package com.auraboot.framework.environment.web;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.environment.dao.mapper.EnvironmentMapper;
import com.auraboot.framework.environment.service.EnvironmentService;
import com.auraboot.framework.environment.service.impl.EnvironmentServiceImpl;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class EnvironmentResolverInterceptorTest {
    @AfterEach void clear() { MetaContext.clear(); }

    @Test void snapshotRequiresSameTenantAndCannotOverrideAnExplicitEnvironment() {
        var mapper = mock(EnvironmentMapper.class);
        EnvironmentService environments = mock(EnvironmentServiceImpl.class);
        var resolver = new EnvironmentResolverInterceptor(mapper, environments, new ObjectMapper());
        var request = new MockHttpServletRequest();
        var response = new MockHttpServletResponse();
        MetaContext.setContext(8L, 42L, "user", "test");
        EnvironmentResolverInterceptor.supplyDefault(request, 8L, 88L);
        assertThat(resolver.preHandle(request, response, this)).isTrue();
        assertThat(MetaContext.getCurrentEnvironmentId()).isEqualTo(88L);
        verifyNoInteractions(mapper, environments);
        MetaContext.setContext(9L, 42L, "user", "test");
        when(environments.findOrCreateDefaultId(9L)).thenReturn(99L);
        assertThat(resolver.preHandle(request, response, this)).isTrue();
        assertThat(MetaContext.getCurrentEnvironmentId()).isEqualTo(99L);
        request.addHeader("X-Environment", "missing");
        assertThat(resolver.preHandle(request, response, this)).isFalse();
        assertThat(response.getStatus()).isEqualTo(404);
    }
}

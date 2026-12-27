package com.auraboot.framework.agent.provider;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class PageTimelineSourceTest {
    @Test void requiresPublishedLocalBindingAndUnambiguousTarget() {
        var permissions = mock(UserPermissionService.class);
        var mapper = mock(DynamicDataMapper.class);
        var queries = mock(NamedQueryService.class);
        var source = new PageTimelineSource(mapper, queries, permissions);
        MetaContext.setContext(1L, 2L, "human", "test");
        try {
            assertNull(source.find(1L, "account", "Timeline"));
            verifyNoInteractions(mapper);
            when(permissions.hasPermission(2L, MetaPermission.QUERY_READ)).thenReturn(true);
            var row = Map.<String, Object>of("caption", "Timeline", "model_code", "activity", "query_code", "events");
            when(mapper.selectByQuery(contains("q.connector_pid IS NULL"), eq(Map.of(
                    "tenant", 1L, "model", "account"))))
                    .thenReturn(List.of(row, row)).thenReturn(List.of(row));
            assertNull(source.find(1L, "account", "Timeline"));
            assertEquals(new PageTimelineSource.Source("activity", "events"), source.find(1L, "account", "Timeline"));
            verifyNoInteractions(queries);
        } finally {
            MetaContext.clear();
        }
    }
}

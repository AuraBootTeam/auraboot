package com.auraboot.framework.agent.provider;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.engine.model.FieldPermissionSet;
import com.auraboot.framework.permission.service.FieldPermissionService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class PublishedPageGuideTest {
    private final DynamicDataMapper mapper = mock(DynamicDataMapper.class);
    private final FieldPermissionService fields = mock(FieldPermissionService.class);
    private final UserPermissionService permissions = mock(UserPermissionService.class);
    private final DynamicDataService data = mock(DynamicDataService.class);
    private final ObjectMapper json = new ObjectMapper();
    private final DslToolProvider dsl = new DslToolProvider(null, data, null, mapper, json, permissions);
    private final PublishedPageGuide guide = new PublishedPageGuide(mapper, data, dsl, fields, permissions, json, mock(PageTimelineSource.class));

    @AfterEach void clean() { MetaContext.clear(); }

    @Test void readsOnlyDeclaredVisibleReferencesAndRechecksTheCurrentMember() {
        MetaContext.setContext(10L, 11L, "human", "test");
        MetaContext.setMemberId(12L);
        assertNull(guide.describe("job", null));
        verifyNoInteractions(mapper);
        when(permissions.hasPermission(11L, "model.job.read")).thenReturn(true);
        when(permissions.hasPermission(11L, "model.item.read")).thenReturn(true);
        when(fields.getFieldPermissions(12L, "job")).thenReturn(FieldPermissionSet.allAllowed(Set.of("asset")));
        when(fields.getFieldPermissions(12L, "item")).thenReturn(FieldPermissionSet.allAllowed(Set.of("parent")));
        var args = Map.<String, Object>of("tenantId", 10L, "model", "job");
        when(mapper.selectByQuery(contains("AS title FROM ab_meta_model"), eq(args)))
                .thenReturn(List.of(Map.of("title", "Job")));
        when(mapper.selectByQuery(contains("AS src_label"), eq(args))).thenReturn(List.of(
                Map.of("src", "item", "field_code", "parent", "dst", "job"),
                Map.of("src", "item", "field_code", "hidden", "dst", "job"),
                Map.of("src", "job", "field_code", "asset", "dst", "private")));
        when(mapper.selectByQuery(contains("AS config FROM ab_command_definition"), eq(args)))
                .thenReturn(List.of(Map.of("display_name", "Add job", "config", "{\"type\":\"create\"}")));
        var view = guide.describe("job", null);
        assertEquals(1, view.references().size());
        assertEquals("parent", view.references().get(0).field());
        assertEquals("item", view.references().get(0).source());
        assertTrue(view.actions().isEmpty());
        when(permissions.hasPermission(11L, "model.job.create")).thenReturn(true);
        when(permissions.hasPermission(11L, "model.item.read")).thenReturn(false);
        var changed = guide.describe("job", null);
        assertTrue(changed.references().isEmpty());
        assertEquals("Add job", changed.actions().get(0).label());
        verifyNoInteractions(data);
    }

    @Test void neverPresentsUnknownOrHiddenStateAsAnExecutableTransition() {
        var state = Map.<String, Object>of("type", "state_transition", "stateField", "phase",
                "fromStates", List.of("repaired"));
        var visible = Set.of("phase");
        var done = Map.<String, Object>of("phase", "done");
        assertEquals("conditional", PublishedPageGuide.availability(state, Map.of(), visible));
        assertEquals("conditional", PublishedPageGuide.availability(state, done, Set.of()));
        assertEquals("blocked", PublishedPageGuide.availability(state, done, visible));
        assertEquals("permitted", PublishedPageGuide.availability(state, Map.of("phase","repaired"), visible));
        var guarded = Map.<String, Object>of("type", "custom", "preconditions",
                List.of(Map.of("field","phase","operator","IN","value",List.of("repaired"))));
        assertEquals("blocked", PublishedPageGuide.availability(guarded, done, visible));
        assertEquals("conditional", PublishedPageGuide.availability(guarded, Map.of("phase","repaired"), visible));
    }
}

package com.auraboot.framework.permission.service;

import com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.plugin.dto.imports.RoleDataScopeDefinitionDTO;
import com.auraboot.framework.plugin.dto.imports.RoleDefinitionDTO;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ReleaseModelGrantsTest {
    private final ApplicationRuntimeDefinitionCatalog catalog = mock(ApplicationRuntimeDefinitionCatalog.class);
    private final RoleMapper roles = mock(RoleMapper.class);
    private final ReleaseModelGrants grants = new ReleaseModelGrants(catalog, roles, "school", true, Optional.empty());
    private final String code = "model.theme.read";

    @BeforeEach void bind() {
        MetaContext.setContext(1L, 2L, "user", "staff");
        MetaContext.setMemberId(3L);
    }
    @AfterEach void clear() { MetaContext.clear(); }

    @Test void requiresExactModelActionAndCurrentMember() {
        assertNull(grants.resolve(4L, "theme", "read", code));
        assertNull(grants.resolve(3L, "theme", "read", "model.theme.update"));
        assertNull(grants.resolve(3L, "student", "read", code));
        verifyNoInteractions(catalog, roles);
        assertNull(grants.resolve(3L, "theme", "read", code));
        verifyNoInteractions(roles);
    }

    @Test void activeAssignmentAndBoundDefinitionMustAgreeAndCannotDropPolicy() {
        var definition = new RoleDefinitionDTO();
        definition.setCode("teacher");
        definition.setPermissions(List.of(code));
        when(catalog.findModel(1L, "school", "theme")).thenReturn(Optional.of(mock(ModelDefinition.class)));
        when(catalog.roles(1L, "school")).thenReturn(List.of(definition));
        var assignment = new RoleMapper.ReleaseRole();
        assignment.setRoleCode("teacher");
        assignment.setAssignmentId(8L);
        assignment.setRoleId(9L);
        when(roles.findBoundReleaseRoles(1L, 2L, 3L, code)).thenReturn(List.of(assignment));
        var result = grants.resolve(3L, "theme", "read", code);
        assertEquals(9L, result.rows().getFirst().getRoleId());
        assertEquals("read", result.permission().getAction());
        assertNull(grants.resolve(3L, "theme", "update", "model.theme.update"));
        assertNull(grants.resolve(3L, "theme", "delete", "model.theme.delete"));
        assignment.setRoleCode("visitor");
        assertNull(grants.resolve(3L, "theme", "read", code));
        assignment.setRoleCode("teacher");
        var scope = new RoleDataScopeDefinitionDTO();
        scope.setPermissionCode(code);
        scope.setScopeType("self");
        definition.setDataScopes(List.of(scope));
        assertNull(grants.resolve(3L, "theme", "read", code));
    }
}

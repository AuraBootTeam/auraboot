package com.auraboot.framework.permission.service;

import com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.entity.Permission;
import com.auraboot.framework.rbac.mapper.RolePermissionMapper.BusinessGrantRow;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import com.auraboot.framework.meta.service.impl.pipeline.phases.ReleaseHandlerFrame;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.JsonNode;

/** Resolve plain release model grants without importing release definitions into the tenant. */
@Service
final class ReleaseModelGrants {
    record Binding(Permission permission, List<BusinessGrantRow> rows) {}

    private final ApplicationRuntimeDefinitionCatalog catalog;
    private final com.auraboot.framework.rbac.mapper.RoleMapper roles;
    private final String application;
    private final boolean primary;
    private final java.util.Optional<DigitalEmployeeSubject> employee;

    ReleaseModelGrants(ApplicationRuntimeDefinitionCatalog catalog,
                           com.auraboot.framework.rbac.mapper.RoleMapper roles,
                           @Value("${aura.application.default-code:}") String application,
                           @Value("${aura.application.definition-read.runtime-primary-enabled:false}") boolean primary,
                           java.util.Optional<DigitalEmployeeSubject> employee) {
        this.catalog = catalog;
        this.roles = roles;
        this.application = application;
        this.primary = primary;
        this.employee = employee;
    }

    private static final ObjectMapper JSON = new ObjectMapper()
            .enable(com.fasterxml.jackson.core.JsonParser.Feature.STRICT_DUPLICATE_DETECTION);

    private JsonNode effect(Long tenant, String code) {
        if (!ReleaseHandlerFrame.active() || !MetaContext.isRootAuthorizedCommand()) return null;
        String command = MetaContext.getAuthorizedCommandCode();
        var bound = catalog.findCommand(tenant, application, command).orElse(null);
        if (bound == null || !command.equals(bound.getCode()) || bound.getExecutionConfig() == null) return null;
        String handler = ReleaseHandlerFrame.handlerFor(bound.getModelCode());
        if (handler == null || handler.isBlank()) return null;
        try {
            var policy = JSON.readTree(bound.getExecutionConfig()).path("handlerParams")
                    .path("releaseEffects").path(handler).path(code);
            if (!policy.isObject() || policy.size() != 2 || !policy.path("roles").isArray()
                    || !policy.path("fields").isArray() || policy.path("fields").isEmpty()) return null;
            for (var field : policy.path("fields"))
                if (!field.isTextual() || !field.textValue().matches("[a-zA-Z][a-zA-Z0-9_]{0,127}")) return null;
            return policy;
        } catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
            throw new IllegalStateException("Invalid bound command configuration", invalid);
        }
    }

    Binding resolve(Long member, String model, String action, String code) {
        if (!primary || application.isBlank() || !List.of("read", "create", "update").contains(action)
                || !("model." + model + "." + action).equals(code)
                || !MetaContext.exists() || member == null || !member.equals(MetaContext.getCurrentMemberId())) return null;
        Long tenant = MetaContext.getCurrentTenantId(), user = MetaContext.getCurrentUserId();
        if (tenant == null || user == null || employee.flatMap(e -> e.current(tenant, user, member)).isPresent()
                || catalog.findModel(tenant, application, model).isEmpty()) return null;
        var active = roles.findBoundReleaseRoles(tenant, user, member, code);
        var rows = new ArrayList<BusinessGrantRow>();
        var effect = effect(tenant, code);
        for (var definition : catalog.roles(tenant, application)) {
            if (definition.getPermissions() == null) continue;
            boolean ordinary = definition.getPermissions().contains(code);
            if (!ordinary && (effect == null || !java.util.stream.StreamSupport.stream(effect.path("roles").spliterator(), false)
                    .anyMatch(role -> role.isTextual() && role.textValue().equals(definition.getCode())))) continue;
            // A role-specific policy cannot be treated as a plain grant.
            if (definition.getPermissionPolicies() != null && definition.getPermissionPolicies().stream()
                    .anyMatch(p -> Objects.equals(code, p.getPermissionCode()))) continue;
            if (definition.getDataScopes() != null && definition.getDataScopes().stream()
                    .anyMatch(p -> Objects.equals(code, p.getPermissionCode()))) continue;
            for (var assignment : active) {
                if (!assignment.getRoleCode().equals(definition.getCode())) continue;
                var row = new BusinessGrantRow();
                row.setId(assignment.getAssignmentId());
                row.setRoleId(assignment.getRoleId());
                row.setGrantType("grant");
                row.setPermissionCode(code);
                if (!ordinary) {
                    var scope = JSON.createObjectNode().put("modelCode", model);
                    scope.putArray("readFields");
                    scope.putArray("writeFields");
                    scope.set("read".equals(action) ? "readFields" : "writeFields", effect.path("fields"));
                    row.setFieldScopeJson(scope.toString());
                }
                rows.add(row);
            }
        }
        if (rows.isEmpty()) return null;
        var definition = new Permission();
        definition.setCode(code);
        definition.setResourceType("model");
        definition.setResourceCode(model);
        definition.setAction(action);
        return new Binding(definition, List.copyOf(rows));
    }
}

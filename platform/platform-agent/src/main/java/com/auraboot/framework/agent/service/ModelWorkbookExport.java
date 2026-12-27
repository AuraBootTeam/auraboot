package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.port.ToolDiscoveryPort;
import com.auraboot.framework.agent.provider.DslToolProvider;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DataExportRequest;
import com.auraboot.framework.meta.dto.DynamicDataExportRequest;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.ExportTaskService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.module.exchange.profile.ExportProfileResolver;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/** A single published dictionary choice is the entire filter. Never accept SQL or fall back to all rows. */
@Service
@RequiredArgsConstructor
public class ModelWorkbookExport {
    static final String TYPE = "model_xlsx";
    static final String PREFIX = "xlsx_model:";
    private static final Pattern MODEL = Pattern.compile("[a-zA-Z][a-zA-Z0-9_]{0,52}");
    private final DslToolProvider provider;
    private final ExportProfileResolver profiles;
    private final UserPermissionService permissions;
    private final DynamicDataService data;
    private final ExportTaskService exports;

    private Map<String, QueryCondition> options(Long tenant, String model) {
        if (tenant == null || model == null || !MODEL.matcher(model).matches() || !MetaContext.exists()
                || !tenant.equals(MetaContext.getCurrentTenantId())) return Map.of();
        Long user = MetaContext.getCurrentUserId();
        if (user == null || !permissions.hasPermission(user, "model." + model + ".read")
                || !permissions.hasPermission(user, "model." + model + ".export")) return Map.of();
        var profile = profiles.requireEnabled(model);
        if (!profile.getScopes().contains(DynamicDataExportRequest.Scope.filtered)
                || !profile.getFormats().contains(DataExportRequest.ExportFormat.EXCEL)) return Map.of();
        return provider.dictionaryFilters(tenant, model, profile.getFields());
    }

    public ToolDiscoveryPort.ToolDef discover(Long tenant, String model) {
        var choices = options(tenant, model);
        if (choices.isEmpty()) return null;
        String code = PREFIX + model;
        return new ToolDiscoveryPort.ToolDef(code, "Export Excel",
                "Export current model rows matching exactly one filter. Ask if the requested scope is not an exact choice.",
                Map.of("type", "object", "properties", Map.of("filter", Map.of("type", "string",
                        "enum", List.copyOf(choices.keySet()))), "required", List.of("filter"), "additionalProperties", false),
                false, TYPE, code, false, true, "L1", "user_confirmation");
    }

    private QueryCondition condition(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        String source = tool.getSourceCode();
        if (source == null || !source.startsWith(PREFIX) || !TYPE.equals(tool.getToolType())
                || !(source.equals(tool.getName()) || source.replace(':', '_').equals(tool.getName()))
                || input == null || input.size() != 1 || !(input.get("filter") instanceof String label)) return null;
        return options(tenant, source.substring(PREFIX.length())).get(label);
    }

    boolean allowed(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        return condition(tenant, tool, input) != null;
    }

    String create(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        var filter = condition(tenant, tool, input);
        if (filter == null) throw new SecurityException("Invalid or unavailable export filter");
        String model = tool.getSourceCode().substring(PREFIX.length());
        var profile = profiles.requireEnabled(model);
        var request = DataExportRequest.builder().format(DataExportRequest.ExportFormat.EXCEL)
                .fields(profiles.resolveFields(profile, null)).conditions(List.of(filter)).includeHeader(true).build();
        return exports.registerModelExport(model, profile.getCode(), request, data.exportData(model, request)).getPid();
    }
}

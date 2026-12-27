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
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import com.auraboot.framework.agent.provider.DslToolProvider.ExportField;
import java.util.Map;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/** Bounded predicates over published business labels. Never accept SQL or fall back to all rows. */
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

    private Map<String, ExportField> options(Long tenant, String model) {
        if (tenant == null || model == null || !MODEL.matcher(model).matches() || !MetaContext.exists()
                || !tenant.equals(MetaContext.getCurrentTenantId())) return Map.of();
        Long user = MetaContext.getCurrentUserId();
        if (user == null || !permissions.hasPermission(user, "model." + model + ".read")
                || !permissions.hasPermission(user, "model." + model + ".export")) return Map.of();
        var profile = profiles.requireEnabled(model);
        if (!profile.getScopes().contains(DynamicDataExportRequest.Scope.filtered)
                || !profile.getFormats().contains(DataExportRequest.ExportFormat.EXCEL)) return Map.of();
        return provider.exportFields(tenant, model, profile.getFields());
    }

    public ToolDiscoveryPort.ToolDef discover(Long tenant, String model) {
        var choices = options(tenant, model);
        if (choices.isEmpty()) return null;
        String code = PREFIX + model;
        var hints = choices.entrySet().stream().map(e -> e.getKey() + " ("
                + (e.getValue().choices().isEmpty() ? e.getValue().type() : e.getValue().choices().values())
                + ")").toList();
        return new ToolDiscoveryPort.ToolDef(code, "Export Excel",
                "Export matching rows. Include ALL requested constraints. Use one string per predicate, "
                + "joined by AND. For alternatives on the same field use IN with | separators. "
                + "Do not approximate unsupported requests. Ask instead.",
                Map.of("type", "object", "properties", Map.of("filters", Map.of(
                        "type", "array", "minItems", 1, "maxItems", 8, "items", Map.of(
                        "type", "string", "description", "Business label, space, operator, space, value. "
                        + "Use = or IN (A|B), also >= <= > < for numbers and ISO dates. No quotes. Fields: " + hints))),
                        "required", List.of("filters"), "additionalProperties", false),
                false, TYPE, code, false, true, "L1", "user_confirmation");
    }

    private static final Pattern CONDITION = Pattern.compile("^(.{1,100}?) (=|>=|<=|>|<|IN) (.{1,256})$");

    static List<QueryCondition> parse(Map<String, ExportField> fields, List<?> predicates) {
        if (predicates.isEmpty() || predicates.size() > 8) return List.of();
        var result = new ArrayList<QueryCondition>();
        for (var raw : predicates) {
            if (!(raw instanceof String text)) return List.of();
            var match = CONDITION.matcher(text);
            if (!match.matches()) return List.of();
            var field = fields.get(match.group(1));
            if (field == null) return List.of();
            var op = switch (match.group(2)) {
                case "=" -> QueryCondition.Operator.EQ;
                case "IN" -> QueryCondition.Operator.IN;
                case ">=" -> QueryCondition.Operator.GE;
                case "<=" -> QueryCondition.Operator.LE;
                case ">" -> QueryCondition.Operator.GT;
                case "<" -> QueryCondition.Operator.LT;
                default -> throw new IllegalArgumentException("Unsupported comparison");
            };
            boolean multiple = op == QueryCondition.Operator.IN;
            if (!multiple && op != QueryCondition.Operator.EQ && (!field.choices().isEmpty()
                    || List.of("string", "text").contains(field.type()))) return List.of();
            String[] items = match.group(3).split("[|]", -1);
            if (multiple ? items.length < 2 || items.length > 16 : items.length != 1) return List.of();
            var values = new ArrayList<Object>();
            for (String item : items) {
                if (item.isBlank() || !item.equals(item.strip())) return List.of();
                Object value = storedValue(field, item);
                if (value == null) return List.of();
                values.add(value);
            }
            var condition = QueryCondition.builder().fieldName(field.code()).operator(op);
            result.add((multiple ? condition.values(values) : condition.value(values.get(0))).build());
        }
        return List.copyOf(result);
    }

    private static Object storedValue(ExportField field, String label) {
        if (!field.choices().isEmpty()) {
            return field.choices().entrySet().stream().filter(e -> label.equals(e.getValue()))
                    .map(Map.Entry::getKey).findFirst().orElse(null);
        }
        try {
            return switch (field.type()) {
                case "date" -> LocalDate.parse(label).toString();
                case "int", "integer" -> Long.valueOf(label);
                case "decimal", "number" -> label.matches("-?[0-9]{1,32}([.][0-9]{1,16})?") ? new BigDecimal(label) : null;
                case "string", "text" -> label;
                default -> null;
            };
        } catch (java.time.DateTimeException | NumberFormatException invalid) {
            return null;
        }
    }

    private List<QueryCondition> conditions(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        String source = tool.getSourceCode();
        if (source == null || !source.startsWith(PREFIX) || !TYPE.equals(tool.getToolType())
                || !(source.equals(tool.getName()) || source.replace(':', '_').equals(tool.getName()))
                || input == null || input.size() != 1) return List.of();
        var fields = options(tenant, source.substring(PREFIX.length()));
        // Previously issued confirmation snapshots carry one display predicate.
        if (input.get("filter") instanceof String label) return parse(fields, List.of(label));
        return input.get("filters") instanceof List<?> filters ? parse(fields, filters) : List.of();
    }

    boolean allowed(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        return !conditions(tenant, tool, input).isEmpty();
    }

    String create(Long tenant, AgentToolDefinition tool, Map<String, Object> input) {
        var filters = conditions(tenant, tool, input);
        if (filters.isEmpty()) throw new SecurityException("Invalid or unavailable export filter");
        String model = tool.getSourceCode().substring(PREFIX.length());
        var profile = profiles.requireEnabled(model);
        var request = DataExportRequest.builder().format(DataExportRequest.ExportFormat.EXCEL)
                .fields(profiles.resolveFields(profile, null)).conditions(filters).includeHeader(true).build();
        return exports.registerModelExport(model, profile.getCode(), request, data.exportData(model, request)).getPid();
    }
}

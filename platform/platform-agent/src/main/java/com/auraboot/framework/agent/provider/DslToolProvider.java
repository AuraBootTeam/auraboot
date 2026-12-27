package com.auraboot.framework.agent.provider;

import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import com.auraboot.framework.meta.dto.NamedQueryTestRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.fasterxml.jackson.core.type.TypeReference;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.CommandExecutor;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.meta.service.QueryCommandParams;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.agent.runtime.policy.RiskScale;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * ToolProvider implementation for DSL-based tools (commands, named queries, list, get-by-id).
 *
 * Discovers tools by reading DSL metadata tables (ab_command_definition, ab_named_query)
 * instead of ab_agent_tool, and executes them via the standard DSL engine services.
 *
 * Tool code conventions:
 * - cmd:{commandCode}  — execute a DSL command
 * - nq:{queryCode}     — execute a named query
 * - list:{modelCode}   — paginated list by model
 * - get:{modelCode}    — get single record by ID
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class DslToolProvider implements ToolProvider {

    private static final String PREFIX_CMD = "cmd:";
    private static final String PREFIX_NQ = "nq:";
    private static final String PREFIX_LIST = "list:";
    private static final String PREFIX_GET = "get:";
    private static final Pattern PARAM_PATTERN = Pattern.compile("#\\{params\\.([A-Za-z0-9_]+)}");
    private static final Set<String> SYSTEM_QUERY_PARAMS = Set.of(
            "tenantId", "currentUserId", "currentUserPid", "page", "pageSize", "offset", "limit");

    private final CommandExecutor commandExecutor;
    private final DynamicDataService dynamicDataService;
    private final NamedQueryService namedQueryService;
    private final DynamicDataMapper dynamicDataMapper;
    private final ObjectMapper objectMapper;
    private final UserPermissionService userPermissionService;

    @Override
    public String providerCode() {
        return "dsl";
    }

    @Override
    public boolean handles(String toolCode) {
        return toolCode != null && (
                toolCode.startsWith(PREFIX_CMD) || toolCode.startsWith(PREFIX_NQ) ||
                toolCode.startsWith(PREFIX_LIST) || toolCode.startsWith(PREFIX_GET));
    }

    @Override
    public List<ToolDefinition> discover(ToolDiscoveryContext ctx) {
        return discover(ctx, null);
    }

    @Override
    public List<ToolDefinition> search(ToolDiscoveryContext ctx, String term) {
        if (ctx.getUserId() == null || ctx.getUserId() <= 0 || term == null || term.isBlank()) return List.of();
        return discover(ctx, term);
    }

    private List<ToolDefinition> discover(ToolDiscoveryContext ctx, String term) {
        // F10 (execution-architecture review, 2026-07-20): this used to return
        // NOTHING when grounding could not infer an object ("too many tools to
        // enumerate"), which meant a turn with no model hint got ZERO DSL tools —
        // the agent could not act at all, and any tool the model still named came
        // back "Tool is not available in this turn" (live-reproduced on the
        // @critical competitive-intelligence scenario). Enumeration cost is a real
        // concern, but the answer is a bounded, deterministic scan — not amputating
        // the agent's entire capability whenever phrasing defeats object inference.
        // Everything downstream (permission filter here, read-only intent filter and
        // maxTools budget upstream, tool policy at execution) is unchanged: this
        // widens DISCOVERY only, never authorization.
        String modelHint = ctx.getModelHint();
        boolean modelScopedHint = modelHint != null && !modelHint.isBlank();
        int maxResults = ctx.getMaxResults() > 0 ? ctx.getMaxResults() : 20;
        List<ToolDefinition> tools = new ArrayList<>();

        // 1. Discover commands for this model
        try {
            // F10 (execution-architecture review, 2026-07-20): when grounding cannot
            // infer the object (modelHint null/blank — routine for cross-model or
            // unusual phrasings), the model_code equality predicate matched NOTHING
            // and the agent was handed ZERO command tools for that turn: it could
            // not act at all, and any tool the model still named came back "Tool is
            // not available in this turn". Command capability must not be hostage to
            // object inference — fall back to a tenant-wide, limit-bounded scan.
            // Deterministic ORDER BY keeps the truncation stable rather than
            // whatever the planner happened to return; policy/permission filtering
            // below and the read-only intent filter upstream are unchanged, so this
            // widens DISCOVERY only, never authorization.
            String preferredType = ctx.getIntentHint();
            boolean prioritizeOperation = preferredType != null
                    && Set.of("create", "update", "delete").contains(preferredType);
            String sql = "SELECT code, display_name, description, agent_hint, input_schema, execution_config, cmd_risk_level, model_code " +
                    "FROM ab_command_definition WHERE status='published' " +
                    "AND tenant_id = #{params.tenantId} " +
                    (modelScopedHint ? "AND model_code = #{params.modelCode} " : "") +
                    "AND (deleted_flag = FALSE OR deleted_flag IS NULL) " +
                    "AND (is_current = TRUE OR is_current IS NULL) " +
                    (prioritizeOperation
                            ? "ORDER BY CASE WHEN execution_config->>'type' = #{params.preferredType} THEN 0 ELSE 1 END, code "
                            : "ORDER BY code ") +
                    "LIMIT #{params.limit}";
            Map<String, Object> sqlParams = new LinkedHashMap<>();
            sqlParams.put("tenantId", ctx.getTenantId());
            sqlParams.put("limit", maxResults);
            if (modelScopedHint) sqlParams.put("modelCode", modelHint);
            if (prioritizeOperation) sqlParams.put("preferredType", preferredType);
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, sqlParams);
            Map<String, Map<String, FieldSchemaInfo>> modelFields = new LinkedHashMap<>();
            for (Map<String, Object> row : rows) {
                String code = (String) row.get("code");
                String displayName = (String) row.get("display_name");
                String description = row.get("agent_hint") != null
                        ? (String) row.get("agent_hint")
                        : (String) row.get("description");
                if (term != null && !ToolDefinition.builder().toolCode(PREFIX_CMD + code).toolName(displayName)
                        .description(description).modelCode((String) row.get("model_code")).build().matches(term)) continue;
                Map<String, Object> executionConfig = parseExecutionConfig(row.get("execution_config"));
                List<String> requiredPermissions = commandPermissions((String) row.get("model_code"), executionConfig);
                if (!hasAnyDeclaredPermission(ctx.getUserId(), requiredPermissions)) {
                    continue;
                }
                boolean readQuery = isReadQueryCommand(code, executionConfig, row.get("cmd_risk_level"));
                String riskLevel = readQuery ? "L0" : normalizeRiskLevel(row.get("cmd_risk_level"), "L1");
                Map<String, Object> parameterSchema = buildCommandParameterSchema(
                        ctx.getTenantId(), (String) row.getOrDefault("model_code", modelHint), row.get("input_schema"), executionConfig, modelFields);
                String configType = String.valueOf(executionConfig.getOrDefault("type", "")).trim();
                tools.add(ToolDefinition.builder()
                        .toolCode(PREFIX_CMD + code)
                        .toolName(displayName != null ? displayName : code)
                        .description(description != null ? description : displayName != null ? displayName : code)
                        .preconditions(executionConfig.get("preconditions"))
                        .providerCode("dsl")
                        .toolType(readQuery ? "dsl_query" : "dsl_command")
                        .sourceCode(code)
                        .modelCode((String) row.get("model_code"))
                        .operationKind(readQuery ? "query" : (configType.isEmpty() ? null : configType))
                        .riskLevel(riskLevel)
                        .requiredPermissions(Set.copyOf(requiredPermissions))
                        .confirmationPolicy(confirmationPolicy(riskLevel))
                        .requiresApproval(isApprovalRisk(riskLevel))
                        .requiresConfirmation(isConfirmationRisk(riskLevel))
                        .parameterSchema(parameterSchema)
                        .build());
            }
        } catch (Exception e) {
            log.warn("Failed to discover DSL commands for model {}: {}", modelHint, e.getMessage());
        }

        // Enumerate published model identifiers once per explicit search, never one provider scan per model.
        List<String> catalogModels = term == null || modelScopedHint ? List.of() :
                dynamicDataMapper.selectByQuery("""
                        SELECT code FROM ab_meta_model WHERE tenant_id = #{params.tenantId}
                        AND status = 'published' AND is_current = TRUE AND deleted_flag = FALSE
                        ORDER BY length(code) DESC, code
                        """, Map.of("tenantId", ctx.getTenantId())).stream()
                        .map(row -> (String) row.get("code")).toList();

        // 2. Discover named queries matching this model
        try {
            String sql = "SELECT code, title, description, purpose, from_sql, parameter_schema " +
                    "FROM ab_named_query " +
                    "WHERE tenant_id = #{params.tenantId} " +
                    (modelScopedHint ? "AND code LIKE #{params.codePattern} " : "") +
                    "AND status = 'published' " +
                    "LIMIT #{params.limit}";
            int remaining = maxResults - tools.size();
            if ((modelScopedHint || term != null) && remaining > 0 && canDiscoverNamedQueries(ctx.getUserId())) {
                List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql,
                        Map.of("tenantId", ctx.getTenantId(), "codePattern", modelHint + "%", "limit", remaining));
                for (Map<String, Object> row : rows) {
                    String code = (String) row.get("code");
                    String title = (String) row.get("title");
                    String description = row.get("purpose") != null
                            ? (String) row.get("purpose")
                            : (String) row.get("description");
                    if (term != null && !ToolDefinition.builder().toolCode(PREFIX_NQ + code)
                            .toolName(title).description(description).build().matches(term)) continue;
                    String owner = modelScopedHint ? modelHint : catalogModels.stream()
                            .filter(m -> code.equals(m) || code.startsWith(m + "_")).findFirst().orElse(null);
                    tools.add(ToolDefinition.builder()
                            .toolCode(PREFIX_NQ + code)
                            .toolName(title != null ? title : code)
                            .description(description)
                            .providerCode("dsl")
                            .toolType("dsl_query")
                            .sourceCode(code)
                            .modelCode(owner)
                            .operationKind("query")
                            .riskLevel("L0")
                            .confirmationPolicy("none")
                            .parameterSchema(buildNamedQueryParameterSchema(
                                    row.get("parameter_schema"), row.get("from_sql")))
                            .build());
                }
            }
        } catch (Exception e) {
            log.warn("Failed to discover named queries for model {}: {}", modelHint, e.getMessage());
        }

        if (modelScopedHint) addModelReads(ctx, modelHint, tools, null);
        for (String model : catalogModels) {
            if (tools.size() >= maxResults) break;
            if ((PREFIX_GET + model).toLowerCase(Locale.ROOT).contains(term)
                    || (PREFIX_LIST + model).toLowerCase(Locale.ROOT).contains(term)) {
                addModelReads(ctx, model, tools, term);
            }
        }
        return term == null ? tools : tools.stream().filter(t -> t.matches(term)).toList();
    }

    private void addModelReads(ToolDiscoveryContext ctx, String modelHint, List<ToolDefinition> tools, String term) {
        if (!canReadModel(ctx.getUserId(), modelHint)) return;
        int maxResults = ctx.getMaxResults() > 0 ? ctx.getMaxResults() : 20;
        if (tools.size() < maxResults && (term == null || (PREFIX_LIST + modelHint).toLowerCase(Locale.ROOT).contains(term))) {
            tools.add(ToolDefinition.builder()
                    .toolCode(PREFIX_LIST + modelHint)
                    .toolName("List " + modelHint)
                    .description("Paginated list of " + modelHint + " records. Params: pageNum, pageSize, keyword.")
                    .providerCode("dsl")
                    .toolType("dsl_query")
                    .sourceCode(modelHint)
                    .modelCode(modelHint)
                    .operationKind("query")
                    .riskLevel("L0")
                    .confirmationPolicy("none")
                    .parameterSchema(listParameterSchema(ctx.getTenantId(), modelHint))
                    .build());
        }
        if (tools.size() < maxResults && (term == null || (PREFIX_GET + modelHint).toLowerCase(Locale.ROOT).contains(term))) {
            tools.add(ToolDefinition.builder()
                    .toolCode(PREFIX_GET + modelHint)
                    .toolName("Get " + modelHint)
                    .description("Get a single " + modelHint + " record by pid. Params: recordPid (required).")
                    .providerCode("dsl")
                    .toolType("dsl_query")
                    .sourceCode(modelHint)
                    .modelCode(modelHint)
                    .operationKind("query")
                    .riskLevel("L0")
                    .confirmationPolicy("none")
                    .parameterSchema(getParameterSchema())
                    .build());
        }
    }

    public Map<String, Object> buildCommandParameterSchema(Long tenantId, String modelCode, Object rawInputSchema,
                                                     Map<String, Object> executionConfig) {
        return buildCommandParameterSchema(tenantId, modelCode, rawInputSchema, executionConfig, new LinkedHashMap<>());
    }

    private Map<String, Object> buildCommandParameterSchema(Long tenantId, String modelCode, Object rawInputSchema,
            Map<String, Object> executionConfig, Map<String, Map<String, FieldSchemaInfo>> modelFields) {
        Map<String, Object> schema = commandFields(tenantId, modelCode, rawInputSchema, executionConfig, modelFields);
        return CommandTargetSchema.merge(schema, modelCode, executionConfig);
    }

    private Map<String, Object> commandFields(Long tenantId, String modelCode, Object rawInputSchema,
            Map<String, Object> executionConfig, Map<String, Map<String, FieldSchemaInfo>> modelFields) {
        Map<String, Object> explicitSchema = parseMap(rawInputSchema);
        if (isUsableSchema(explicitSchema)) {
            return explicitSchema;
        }

        Object inputFieldsObj = executionConfig != null ? executionConfig.get("inputFields") : null;
        if (!(inputFieldsObj instanceof List<?> inputFields) || inputFields.isEmpty()) {
            return objectSchema(Map.of(), List.of());
        }

        Set<String> fieldCodes = new LinkedHashSet<>();
        for (Object field : inputFields) {
            if (field != null && !String.valueOf(field).isBlank()) {
                fieldCodes.add(String.valueOf(field));
            }
        }

        Map<String, FieldSchemaInfo> fieldInfo = modelCode == null ? Map.of()
                : modelFields.computeIfAbsent(modelCode, code -> loadModelFieldInfo(tenantId, code));
        Map<String, Object> properties = new LinkedHashMap<>();
        List<String> required = new ArrayList<>();
        for (String fieldCode : fieldCodes) {
            FieldSchemaInfo info = fieldInfo.get(fieldCode);
            Map<String, Object> propertySchema = jsonTypeFor(info != null ? info.dataType() : "text", fieldCode);
            if (info != null && "string".equals(propertySchema.get("type"))) {
                if (!info.choices().isEmpty()) {
                    propertySchema.put("enum", List.copyOf(info.choices().keySet()));
                    propertySchema.put("description", "Use one of the following dictionary codes. Code to label mapping " + info.choices());
                } else if (info.target() != null && info.target().matches("[a-zA-Z0-9_]+")) {
                    propertySchema.put("description", "PID of " + info.target() + ". Only supply a verified reference to this model.");
                } else if (fieldCode.endsWith("_related_model")) {
                    propertySchema.put("description", "Full model code of the related record, including any suffix. Match its reference target exactly.");
                }
            }
            if (info != null && info.label() != null && !info.label().isBlank()) {
                propertySchema.put("title", info.label());
            }
            boolean generated = executionConfig.get("autoSetFields") instanceof Map<?, ?> defaults
                    && defaults.get(fieldCode) instanceof Map<?, ?> rule
                    && rule.get("strategy") instanceof String strategy
                    && switch (strategy) {
                        case "current_datetime", "current_date", "current_user_pid", "current_user", "current_username",
                                "current_tenant", "uuid", "auto_generate" -> true;
                        case "fixed_value", "default_value" -> rule.get("value") != null;
                        default -> false;
                    };
            if (info != null && info.required() && info.editable() && !generated
                    && !"update".equalsIgnoreCase(String.valueOf(executionConfig.get("type")))) {
                required.add(fieldCode);
                if ("string".equals(propertySchema.get("type"))) {
                    propertySchema.put("minLength", 1);
                }
            }
            if (executionConfig.get("handlerParams") instanceof Map<?,?> params
                    && params.get("quantityGap") instanceof Map<?,?> gap && fieldCode.equals(gap.get("demand"))) {
                propertySchema.put("description", "Original total quantity explicitly requested by the user, before deducting available stock.");
                if (!required.contains(fieldCode)) required.add(fieldCode);
            }
            properties.put(fieldCode, propertySchema);
        }
        return objectSchema(properties, required);
    }

    private Map<String, Object> buildNamedQueryParameterSchema(Object rawParameterSchema, Object fromSql) {
        Map<String, Object> explicitSchema = parseMap(rawParameterSchema);
        if (isUsableSchema(explicitSchema)) {
            return explicitSchema;
        }

        Set<String> params = new LinkedHashSet<>();
        Matcher matcher = PARAM_PATTERN.matcher(fromSql != null ? String.valueOf(fromSql) : "");
        while (matcher.find()) {
            String param = matcher.group(1);
            if (!SYSTEM_QUERY_PARAMS.contains(param)) {
                params.add(param);
            }
        }

        Map<String, Object> properties = new LinkedHashMap<>();
        for (String param : params) {
            properties.put(param, Map.of("type", "string", "description", "NamedQuery parameter " + param));
        }
        return objectSchema(properties, List.of());
    }

    /** Only unambiguous business labels can be used for typed export conditions. */
    public Map<String, ExportField> exportFields(Long tenant, String model, List<String> fields) {
        Map<String, ExportField> result = new LinkedHashMap<>();
        for (var entry : loadModelFieldInfo(tenant, model).entrySet()) {
            var field = entry.getValue();
            if (!fields.isEmpty() && !fields.contains(entry.getKey())) continue;
            if (field.label() == null || field.label().isBlank() || field.target() != null) continue;
            String type = field.dataType().toLowerCase(Locale.ROOT);
            if (field.choices().isEmpty() && !Set.of("string", "text", "date", "integer", "int", "decimal", "number").contains(type)) continue;
            if (field.choices().size() != new java.util.HashSet<>(field.choices().values()).size()) return Map.of();
            if (result.putIfAbsent(field.label(), new ExportField(entry.getKey(), type, field.choices())) != null
                    || result.size() > 128) return Map.of();
        }
        return result;
    }

    public record ExportField(String code, String type, Map<String, Object> choices) {}

    public Map<String, QueryCondition> dictionaryFilters(Long tenant, String model, List<String> fields) {
        return dictionaryFilters(loadModelFieldInfo(tenant, model), fields);
    }

    private Map<String, QueryCondition> dictionaryFilters(Map<String, FieldSchemaInfo> definitions, List<String> fields) {
        Map<String, QueryCondition> filters = new LinkedHashMap<>();
        for (var entry : definitions.entrySet()) {
            var field = entry.getValue();
            if (!fields.isEmpty() && !fields.contains(entry.getKey())) continue;
            if (field.label() == null || field.label().isBlank()) continue;
            for (var choice : field.choices().entrySet()) {
                String label = field.label() + " = " + choice.getValue();
                var filter = QueryCondition.builder().fieldName(entry.getKey())
                        .operator(QueryCondition.Operator.EQ).value(choice.getKey()).build();
                if (filters.putIfAbsent(label, filter) != null || filters.size() > 128) return Map.of();
            }
        }
        return filters;
    }

    private Map<String, Object> listParameterSchema(Long tenantId, String modelCode) {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("pageNum", Map.of("type", "integer", "minimum", 1));
        properties.put("pageSize", Map.of("type", "integer", "minimum", 1, "maximum", 1000));
        properties.put("keyword", Map.of("type", "string"));
        var definitions = loadModelFieldInfo(tenantId, modelCode);
        var rows = definitions.entrySet().stream().map(e -> Map.<String, Object>of(
                "code", e.getKey(), "data_type", e.getValue().dataType())).toList();
        var filters = new LinkedHashMap<>(com.auraboot.framework.agent.util.DslListFilterSchema.forFields(rows));
        var choices = dictionaryFilters(definitions, List.of());
        if (!choices.isEmpty()) {
            var hints = choices.entrySet().stream().map(e -> e.getKey() + " => "
                    + e.getValue().getFieldName() + " EQ " + e.getValue().getValue()).toList();
            filters.put("description", filters.get("description") + " Apply matching filters on the server: " + hints);
        }
        properties.put("filters", filters);
        return objectSchema(properties, List.of());
    }

    private Map<String, Object> getParameterSchema() {
        return objectSchema(recordPidProperties("Record pid to fetch"), List.of("recordPid"));
    }

    private Map<String, Object> recordPidProperties(String description) {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("recordPid", Map.of("type", "string", "description", description));
        return properties;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> parseMap(Object value) {
        if (value == null) {
            return Map.of();
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> result = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                if (entry.getKey() != null) {
                    result.put(String.valueOf(entry.getKey()), entry.getValue());
                }
            }
            return result;
        }
        String text = String.valueOf(value);
        if (text.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(text, new TypeReference<Map<String, Object>>() {});
        } catch (Exception e) {
            log.debug("Failed to parse DSL tool parameter schema: {}", e.getMessage());
            return Map.of();
        }
    }

    private boolean isUsableSchema(Map<String, Object> schema) {
        Object properties = schema.get("properties");
        return "object".equals(schema.get("type"))
                && properties instanceof Map<?, ?> map
                && !map.isEmpty();
    }

    // Generated CRUD commands inherit model permissions even without a custom permission list.
    List<String> commandPermissions(String model, Map<String, Object> config) {
        var explicit = extractPermissions(config.get("permissions"));
        String op = String.valueOf(config.get("type")).toLowerCase(Locale.ROOT);
        if (!explicit.isEmpty() || model == null || model.isBlank()
                || !Set.of("create", "update", "delete").contains(op)) return explicit;
        return List.of("model." + model + "." + op);
    }

    boolean hasAnyDeclaredPermission(Long userId, Object rawPermissions) {
        if (userId == null) {
            return true;
        }
        List<String> permissions = extractPermissions(rawPermissions);
        if (permissions.isEmpty()) {
            return true;
        }
        for (String permission : permissions) {
            if (userPermissionService.hasPermission(userId, permission)) {
                return true;
            }
        }
        return false;
    }

    private boolean canReadModel(Long userId, String modelCode) {
        return userId == null || userPermissionService.hasPermission(userId, "model." + modelCode + ".read");
    }

    private boolean canDiscoverNamedQueries(Long userId) {
        return userId == null
                || userPermissionService.hasPermission(userId, MetaPermission.QUERY_READ)
                || userPermissionService.hasPermission(userId, MetaPermission.DATASOURCE_READ);
    }

    private List<String> extractPermissions(Object rawPermissions) {
        if (!(rawPermissions instanceof List<?> values) || values.isEmpty()) {
            return List.of();
        }
        List<String> permissions = new ArrayList<>();
        for (Object value : values) {
            if (value != null && !String.valueOf(value).isBlank()) {
                permissions.add(String.valueOf(value));
            }
        }
        return permissions;
    }

    Map<String, FieldSchemaInfo> loadModelFieldInfo(Long tenantId, String modelCode) {
        try {
            // Only complete, bounded single-select dictionaries can constrain an input.
            // Never publish a subset as the set of valid choices.
            String sql = """
                    SELECT f.code, f.data_type, coalesce(f.extension::jsonb->>'displayName',
                           f.extension::jsonb->'extension'->>'displayName') AS field_label,
                           b.required, b.editable, f.ref_target::text AS target_ref,
                      (SELECT CASE WHEN count(*) BETWEEN 1 AND 32
                                   THEN jsonb_object_agg(options.value, options.label)::text END
                       FROM (
                          SELECT i.value, i.label
                          FROM ab_dict d JOIN ab_dict_item i ON i.dict_id=d.id AND i.tenant_id=d.tenant_id
                          WHERE NOT coalesce(fd.allow_multiple,false) AND d.tenant_id=m.tenant_id AND d.status='published' AND d.is_current AND NOT d.deleted_flag
                            AND d.code=coalesce(nullif(b.dict_override_code,''), fd.dict_code)
                            AND i.status='enabled' AND i.value IS NOT NULL
                          LIMIT 33
                       ) options) AS choices
                    FROM ab_meta_field f
                    JOIN ab_meta_model_field_binding b ON b.field_id=f.id
                    JOIN ab_meta_model m ON m.id=b.model_id
                    LEFT JOIN ab_meta_field_dict_binding fd ON fd.field_id=f.id AND fd.tenant_id=m.tenant_id
                        AND NOT fd.deleted_flag
                    WHERE m.tenant_id = #{params.tenantId} AND m.code = #{params.modelCode}
                      AND m.status='published'
                      AND (m.deleted_flag = FALSE OR m.deleted_flag IS NULL)
                      AND (f.deleted_flag = FALSE OR f.deleted_flag IS NULL)
                      AND (b.deleted_flag = FALSE OR b.deleted_flag IS NULL)
                      AND (m.is_current = TRUE OR m.is_current IS NULL)
                      AND (f.is_current = TRUE OR f.is_current IS NULL)
                    ORDER BY b.field_order
                    """;
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql,
                    Map.of("tenantId", tenantId, "modelCode", modelCode));
            Map<String, FieldSchemaInfo> result = new LinkedHashMap<>();
            for (Map<String, Object> row : rows) {
                String code = String.valueOf(row.get("code"));
                result.put(code, new FieldSchemaInfo(
                        String.valueOf(row.getOrDefault("data_type", "text")),
                        Boolean.TRUE.equals(row.get("required")),
                        !Boolean.FALSE.equals(row.get("editable")),
                        parseMap(row.get("choices")),
                        parseMap(row.get("target_ref")).get("targetEntity") instanceof String target ? target : null, (String) row.get("field_label")));
            }
            return result;
        } catch (Exception e) {
            throw new IllegalStateException("Cannot infer command fields for " + modelCode, e);
        }
    }

    private Map<String, Object> jsonTypeFor(String dataType, String fieldCode) {
        String normalized = dataType != null ? dataType.toLowerCase(Locale.ROOT) : "text";
        Map<String, Object> schema = new LinkedHashMap<>();
        if (normalized.contains("int")) {
            schema.put("type", "integer");
        } else if (normalized.contains("decimal") || normalized.contains("number")
                || normalized.contains("double") || normalized.contains("float")
                || normalized.contains("currency")) {
            schema.put("type", "number");
        } else if (normalized.contains("bool")) {
            schema.put("type", "boolean");
        } else if (normalized.equals("date")) {
            schema.put("type", "string");
            schema.put("format", "date");
        } else if (normalized.contains("time")) {
            schema.put("type", "string");
            schema.put("format", "date-time");
        } else if (normalized.contains("json")) {
            schema.put("type", "object");
        } else {
            schema.put("type", "string");
        }
        schema.put("description", "DSL field " + fieldCode);
        return schema;
    }

    private Map<String, Object> objectSchema(Map<String, Object> properties, List<String> required) {
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", properties != null ? properties : Map.of());
        if (required != null && !required.isEmpty()) {
            schema.put("required", required);
        }
        return schema;
    }

    record FieldSchemaInfo(String dataType, boolean required, boolean editable,
                                   Map<String, Object> choices, String target, String label) {}

    @Override
    public ProviderExecutionResult execute(Long tenantId, String toolCode, Map<String, Object> params) {
        long start = System.currentTimeMillis();
        try {
            if (toolCode.startsWith(PREFIX_CMD)) {
                return executeCommand(tenantId, toolCode.substring(PREFIX_CMD.length()), params, start);
            } else if (toolCode.startsWith(PREFIX_NQ)) {
                return executeNamedQuery(toolCode.substring(PREFIX_NQ.length()), params, start);
            } else if (toolCode.startsWith(PREFIX_LIST)) {
                return executeList(toolCode.substring(PREFIX_LIST.length()), params, start);
            } else if (toolCode.startsWith(PREFIX_GET)) {
                return executeGetById(toolCode.substring(PREFIX_GET.length()), params, start);
            }

            return ProviderExecutionResult.builder()
                    .success(false)
                    .errorMessage("Unknown DSL tool code prefix: " + toolCode)
                    .durationMs(System.currentTimeMillis() - start)
                    .build();
        } catch (Exception e) {
            log.error("DSL tool execution failed: toolCode={}, error={}", toolCode, e.getMessage());
            return ProviderExecutionResult.builder()
                    .success(false)
                    .errorMessage(e.getMessage())
                    .durationMs(System.currentTimeMillis() - start)
                    .build();
        }
    }

    // ========== Execution Methods ==========

    private ProviderExecutionResult executeCommand(Long tenantId, String commandCode, Map<String, Object> params, long start) {
        Map<String, Object> command = loadCommandMetadata(tenantId, commandCode);
        if (command != null) {
            String modelCode = (String) command.get("model_code");
            Map<String, Object> executionConfig = parseExecutionConfig(command.get("execution_config"));
            var required = commandPermissions(modelCode, executionConfig);
            if (!required.isEmpty() && extractPermissions(executionConfig.get("permissions")).isEmpty()
                    && (!MetaContext.exists() || MetaContext.getCurrentUserId() == null
                    || !hasAnyDeclaredPermission(MetaContext.getCurrentUserId(), required))) {
                throw new SecurityException("Model operation is not permitted");
            }
            if (isReadQueryCommand(commandCode, executionConfig, command.get("cmd_risk_level"))
                    && modelCode != null && !modelCode.isBlank()) {
                if (isDetailQueryCommand(commandCode, params)) {
                    return executeGetById(modelCode, params, start);
                }
                return executeList(modelCode, params, start);
            }
        }

        CommandExecuteRequest req = new CommandExecuteRequest();
        if (params != null && params.get("recordPid") instanceof String pid && !pid.isBlank()) {
            req.setTargetRecordId(pid);
        }
        req.setPayload(params != null ? params : Map.of());
        CommandExecuteResult cmdResult = commandExecutor.execute(commandCode, req);
        return ProviderExecutionResult.builder()
                .success(true)
                .data(cmdResult.getData() != null ? cmdResult.getData() : Map.of())
                .durationMs(System.currentTimeMillis() - start)
                .build();
    }

    private ProviderExecutionResult executeNamedQuery(String queryCode, Map<String, Object> params, long start) {
        NamedQueryTestRequest nqReq = new NamedQueryTestRequest();
        nqReq.setParameters(params);
        PaginationResult<Map<String, Object>> result = namedQueryService.executeQuery(queryCode, nqReq);
        List<Map<String, Object>> records = result.getRecords() != null ? result.getRecords() : List.of();
        return ProviderExecutionResult.builder()
                .success(true)
                .data(Map.of("total", result.getTotal(), "records", records))
                .durationMs(System.currentTimeMillis() - start)
                .build();
    }

    private ProviderExecutionResult executeList(String modelCode, Map<String, Object> params, long start) {
        PaginationResult<Map<String, Object>> result = dynamicDataService.list(modelCode,
                QueryCommandParams.toRequest(objectMapper, params, false));
        List<Map<String, Object>> records = result.getRecords() != null ? result.getRecords() : List.of();
        return ProviderExecutionResult.builder()
                .success(true)
                .data(Map.of("total", result.getTotal(), "records", records))
                .durationMs(System.currentTimeMillis() - start)
                .build();
    }

    private ProviderExecutionResult executeGetById(String modelCode, Map<String, Object> params, long start) {
        String recordPid = extractRecordPid(params);
        if (recordPid == null) {
            return ProviderExecutionResult.builder()
                    .success(false)
                    .errorMessage("recordPid is required for get: tool")
                    .durationMs(System.currentTimeMillis() - start)
                    .build();
        }
        Map<String, Object> record = dynamicDataService.getById(modelCode, recordPid);
        return ProviderExecutionResult.builder()
                .success(record != null)
                .data(record != null ? Map.of("record", record) : Map.of())
                .errorMessage(record == null ? "Record not found: " + recordPid : null)
                .durationMs(System.currentTimeMillis() - start)
                .build();
    }

    private String extractRecordPid(Map<String, Object> params) {
        if (params == null) return null;
        Object recordPid = params.get("recordPid");
        return recordPid != null ? String.valueOf(recordPid) : null;
    }

    // ========== Helpers ==========

    private Map<String, Object> loadCommandMetadata(Long tenantId, String commandCode) {
        String sql = "SELECT model_code, execution_config, cmd_risk_level " +
                "FROM ab_command_definition WHERE status='published' " +
                "AND tenant_id = #{params.tenantId} " +
                "AND code = #{params.code} " +
                "AND (deleted_flag = FALSE OR deleted_flag IS NULL) " +
                "AND (is_current = TRUE OR is_current IS NULL) " +
                "LIMIT 1";
        List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql,
                Map.of("tenantId", tenantId, "code", commandCode));
        return rows.isEmpty() ? null : rows.get(0);
    }

    Map<String, Object> parseExecutionConfig(Object raw) {
        if (raw == null) return Map.of();
        if (raw instanceof Map<?, ?> map) {
            Map<String, Object> result = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                if (entry.getKey() != null) {
                    result.put(String.valueOf(entry.getKey()), entry.getValue());
                }
            }
            return result;
        }
        String text = String.valueOf(raw);
        if (text.isBlank()) return Map.of();
        try {
            return objectMapper.readValue(text, new TypeReference<Map<String, Object>>() {});
        } catch (Exception e) {
            log.debug("Failed to parse command execution_config: {}", text, e);
            return Map.of();
        }
    }

    private boolean isReadQueryCommand(String commandCode, Map<String, Object> executionConfig, Object riskLevel) {
        String type = String.valueOf(executionConfig.getOrDefault("type", "")).toLowerCase(Locale.ROOT);
        String risk = riskLevel != null ? String.valueOf(riskLevel).toLowerCase(Locale.ROOT) : "";
        String normalizedCode = commandCode != null ? commandCode.toLowerCase(Locale.ROOT) : "";
        return "query".equals(type)
                || "l0".equals(risk)
                || normalizedCode.contains(":list_")
                || normalizedCode.contains(":detail_")
                || normalizedCode.contains(":get_")
                || normalizedCode.contains(":search_");
    }

    private String normalizeRiskLevel(Object riskLevel, String fallback) {
        return RiskScale.parseOrDefault(
                riskLevel,
                RiskScale.parseOrDefault(fallback, RiskScale.L1)).code();
    }

    private String confirmationPolicy(String riskLevel) {
        return switch (normalizeRiskLevel(riskLevel, "L1")) {
            case "L2" -> "confirm";
            case "L3" -> "confirm_with_detail";
            case "L4" -> "approval_required";
            default -> "none";
        };
    }

    private boolean isConfirmationRisk(String riskLevel) {
        return "L2".equals(normalizeRiskLevel(riskLevel, "L1"));
    }

    private boolean isApprovalRisk(String riskLevel) {
        String normalized = normalizeRiskLevel(riskLevel, "L1");
        return "L3".equals(normalized) || "L4".equals(normalized);
    }

    private boolean isDetailQueryCommand(String commandCode, Map<String, Object> params) {
        if (params != null && params.containsKey("recordPid")) {
            String code = commandCode != null ? commandCode.toLowerCase(Locale.ROOT) : "";
            return code.contains(":detail_") || code.contains(":get_");
        }
        return false;
    }
}

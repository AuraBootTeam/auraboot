package com.auraboot.framework.meta.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.service.RuntimeAccessReads;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.common.util.LogSanitizer;
import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.entity.DictItem;
import com.auraboot.framework.meta.service.DictService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.meta.service.PageSchemaService;
import com.auraboot.framework.meta.service.RecordCapabilityService;
import com.auraboot.framework.meta.service.impl.ExportTaskService;
import com.auraboot.module.exchange.profile.ExportProfile;
import com.auraboot.module.exchange.profile.ExportProfileResolver;
import com.auraboot.framework.meta.util.PageKeyConverter;
import com.auraboot.framework.meta.util.PublicRecordSanitizer;
import com.auraboot.framework.organization.service.OrganizationService;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.permission.service.RecordShareService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.util.StringUtils;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;
import jakarta.servlet.http.HttpServletResponse;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Collections;
import java.util.Optional;
import java.util.Set;


/**
 * 动态CRUD控制器
 * 基于页面定义提供统一的CRUD操作接口
 * 
 * 注意: 动态数据操作基于运行时模型定义，不涉及 Git-First 流程
 *
 * @author AuraBoot Team
 * @since 1.0.0
 */
@Slf4j
@Validated
@RestController
@RequestMapping("/api/dynamic")
@Tag(name = "动态CRUD管理", description = "基于页面定义的统一CRUD操作接口")
public class DynamicController {

    static final int MAX_BATCH_SIZE = 500;
    static final String RECORD_INTERNAL_ID_RESOLVER = "$recordInternalId";
    static final String CURRENT_DEPARTMENT_OWNER_PIDS_RESOLVER = "$currentDepartmentOwnerPids";
    static final String CURRENT_SHARED_RECORD_PIDS_RESOLVER = "$currentSharedRecordPids";
    static final Set<String> AUDIT_USER_DISPLAY_FIELDS = Set.of("created_by", "updated_by");

    private static String logSafe(Object value) {
        return LogSanitizer.safe(value);
    }

    @Autowired
    private DynamicDataService dynamicDataService;

    @Autowired
    private DictService dictService;

    @Autowired
    private NamedQueryService namedQueryService;

    @Autowired
    private MetaModelService metaModelService;

    @Autowired
    private PageSchemaService pageSchemaService;

    @Autowired
    private UserPermissionService userPermissionService;

    @Autowired
    private RecordCapabilityService recordCapabilityService;

    @Autowired
    private com.auraboot.framework.meta.service.impl.CommandEffectExecutor commandEffectExecutor;

    @Autowired(required = false)
    private com.auraboot.framework.meta.service.CommandExecutor synthesizedCommandExecutor;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.meta.synthesized.DynamicWriteCommandSeedService dynamicWriteCommandSeedService;

    @org.springframework.beans.factory.annotation.Value("${aura.command.synthesized-dynamic-writes:true}")
    private boolean synthesizedDynamicWrites;

    @Autowired
    private OrganizationService organizationService;

    @Autowired
    private RecordShareService recordShareService;

    @Autowired
    private ExportTaskService exportTaskService;

    @Autowired
    private ExportProfileResolver exportProfileResolver;

    @Autowired
    private com.auraboot.framework.meta.service.ModelFieldBindingService modelFieldBindingService;

    @Autowired
    private com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog applicationRuntimeDefinitionCatalog;

    @org.springframework.beans.factory.annotation.Value("${aura.application.definition-read.runtime-primary-enabled:false}")
    private boolean applicationRuntimePrimaryEnabled;

    @org.springframework.beans.factory.annotation.Value("${aura.application.default-code:}")
    private String defaultApplicationCode;
    /**
     * 分页查询数据
     *
     * ✅ 修复: 改为使用 @RequestParam 接收分页参数,符合 RESTful 规范
     * 前端已使用 GET + query params,后端需对应修改
     */
    private static final ObjectMapper filterMapper = new ObjectMapper();

    @com.auraboot.framework.openplatform.service.OpenApiEndpointCandidate(code = "dynamic.list", adapter = com.auraboot.framework.openplatform.service.OpenApiEndpointKind.RESOURCE_LIST, version = "1", name = "List records", chineseName = "查询记录列表")
    @GetMapping("/{pageKey}/list")
    @Operation(summary = "分页查询数据", description = "根据页面定义进行分页查询。当页面DSL指定dataSource.type='namedQuery'时，前端传入queryCode参数直接执行NamedQuery。")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<PaginationResult<Map<String, Object>>> list(
            @Parameter(description = "页面Key")
            @PathVariable String pageKey,

            @Parameter(description = "页码")
            @RequestParam(defaultValue = "1") @Min(1) Integer pageNum,

            @Parameter(description = "每页大小")
            @RequestParam(defaultValue = "10") @Min(1) @Max(500) Integer pageSize,

            @Parameter(description = "关键词搜索")
            @RequestParam(required = false) String keyword,

            @Parameter(description = "字段过滤条件 JSON 数组, e.g. [{\"fieldName\":\"status\",\"operator\":\"EQ\",\"value\":\"DRAFT\"}]")
            @RequestParam(required = false) String filters,

            @Parameter(description = "排序字段, e.g. created_at")
            @RequestParam(required = false) String sortField,

            @Parameter(description = "排序方向: ASC or DESC")
            @RequestParam(required = false) String sortOrder,

            @Parameter(description = "Multi-field sort, comma-separated field:direction pairs, e.g. created_at:desc,price:asc. Takes precedence over sortField/sortOrder when provided. Max 5 fields.")
            @RequestParam(required = false) String sortFields,

            @Parameter(description = "NamedQuery code — when provided, data is fetched from a NamedQuery instead of the model table")
            @RequestParam(required = false) String queryCode,

            @Parameter(description = "Comma-separated audit user fields to resolve for this visible list, limited to created_by and updated_by")
            @RequestParam(required = false) String auditUserDisplayFields,

            @Parameter(description = "Public pid cursor for keyset pagination. Pass the nextCursor value from the previous response to fetch the next page efficiently. When provided, pageNum is ignored and WHERE pid > cursor is used instead of OFFSET.")
            @RequestParam(required = false) String cursor,

            @Parameter(description = "Optional comma-separated field hints for ordinary physical lists")
            @RequestParam(required = false) String listFields,
            @RequestParam(defaultValue = "onDemand") DynamicQueryRequest.CountMode countMode) {

        log.info("分页查询数据: pageKey={}, pageNum={}, pageSize={}, keyword={}, filters={}, sortFields={}, queryCode={}, cursor={}",
            logSafe(pageKey), pageNum, pageSize, logSafe(keyword), logSafe(filters),
                logSafe(sortFields), logSafe(queryCode), cursor);

        var resolved = resolveModelCodeFromMapping(pageKey, () -> findListModelCodeQuietly(pageKey));
        String modelCode = resolved.code();
        List<QueryCondition> conditions = resolveRuntimeFilterValues(parseFilters(filters), modelCode);
        List<SortField> parsedSortFields = parseSortFields(sortFields, sortField, sortOrder);

        DynamicQueryRequest queryRequest = DynamicQueryRequest.builder().countMode(countMode)
                .pageNum(pageNum)
                .pageSize(pageSize)
                .keyword(keyword)
                .conditions(conditions.isEmpty() ? null : conditions)
                .sortFields(parsedSortFields.isEmpty() ? null : parsedSortFields)
                .listFields(queryCode == null ? listFields : null)
                .auditUserDisplayFields(parseAuditUserDisplayFields(auditUserDisplayFields))
                .cursor(cursor)
                .build();

        // Resolve model code from pageKey.
        // Priority: if the raw pageKey is itself a valid model code, use it as-is.
        // This handles model codes that end in page-type suffixes (e.g. sl_price_list)
        // which would be incorrectly stripped by PageKeyConverter (to sl_price).
        // If queryCode is provided, delegate to NamedQuery execution.
        if (queryCode != null && !queryCode.isBlank()) {
            PaginationResult<Map<String, Object>> result = dynamicDataService.listByQueryCode(queryCode, queryRequest);
            return ApiResponse.success(PublicRecordSanitizer.sanitizePage(result));
        }

        // For VIEW models (no physical table), fallback to same-code NamedQuery when available.
        // This keeps /api/dynamic/{pageKey}/list usable for view-style pages.
        try {
            Optional<ModelDefinition> modelOpt = resolved.direct().or(() -> metaModelService.getModelDefinition(modelCode));
            if (modelOpt.isPresent() && "view".equalsIgnoreCase(modelOpt.get().getModelType())) {
                NamedQueryDTO namedQuery = namedQueryService.findByCode(modelCode);
                if (namedQuery != null && namedQuery.getCode() != null && !namedQuery.getCode().isBlank()) {
                    PaginationResult<Map<String, Object>> result = dynamicDataService.listByQueryCode(namedQuery.getCode(), queryRequest);
                    return ApiResponse.success(PublicRecordSanitizer.sanitizePage(result));
                }
            }
        } catch (Exception e) {
            log.debug("VIEW fallback to named query skipped for modelCode={}: {}",
                    logSafe(modelCode), logSafe(e.getMessage()));
        }

        return ApiResponse.success(readModelPage(modelCode, queryRequest));
    }

    private PaginationResult<Map<String, Object>> readModelPage(String modelCode, DynamicQueryRequest queryRequest) {
        return PublicRecordSanitizer.sanitizePage(dynamicDataService.list(modelCode, queryRequest));
    }

    public record UpdatedWindow(List<Map<String, Object>> records, Long total, boolean hasMore,
                                String afterPid, java.time.Instant afterUpdatedAt) {
        public UpdatedWindow {
            records = PublicRecordSanitizer.sanitizeRecords(records);
        }
    }

    @GetMapping("/{pageKey}/updated-window")
    @Operation(summary = "Continue the default updated_at DESC, pid ASC order without an offset")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<UpdatedWindow> updatedWindow(
            @PathVariable String pageKey,
            @RequestParam(defaultValue = "20") @Min(1) @Max(500) Integer pageSize,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String filters,
            @RequestParam(required = false) @jakarta.validation.constraints.Size(max = 128) String afterPid,
            @RequestParam(required = false) java.time.Instant afterUpdatedAt,
            @RequestParam(defaultValue = "false") boolean exactTotal) {
        if (pageSize == null || pageSize < 1 || pageSize > 500) {
            return ApiResponse.error("Window size must be between 1 and 500");
        }
        if ((afterPid == null && afterUpdatedAt != null) || (afterPid != null && afterPid.isBlank())) {
            return ApiResponse.error("Invalid window anchor");
        }
        String model = resolveModelCodeFromMapping(pageKey, () -> findListModelCodeQuietly(pageKey)).code();
        var conditions = resolveRuntimeFilterValues(parseFilters(filters), model);
        var query = DynamicQueryRequest.builder().pageNum(1).pageSize(Math.incrementExact(pageSize)).keyword(keyword)
                .conditions(conditions.isEmpty() ? null : conditions).updatedWindow(true).recordsOnly(!exactTotal)
                .countMode(exactTotal ? DynamicQueryRequest.CountMode.exact : DynamicQueryRequest.CountMode.none)
                .keysetContinuation(afterPid == null ? null : new DynamicQueryRequest.KeysetContinuation(
                        "updated_at", "DESC", afterUpdatedAt == null ? null : java.sql.Timestamp.from(afterUpdatedAt), afterPid))
                .build();
        var result = dynamicDataService.list(model, query);
        var rows = result.getRecords();
        boolean more = rows.size() > pageSize;
        String pid = null;
        java.time.Instant timestamp = null;
        if (more) {
            rows = rows.subList(0, pageSize);
            var last = rows.getLast();
            if (!(last.get("pid") instanceof String key) || key.isBlank() || !last.containsKey("updated_at")) {
                return ApiResponse.error("Window requires readable pid and updated_at");
            }
            pid = key;
            Object time = last.get("updated_at");
            if (time instanceof java.util.Date date) timestamp = date.toInstant();
            else if (time instanceof java.time.OffsetDateTime offset) timestamp = offset.toInstant();
            else if (time instanceof java.time.Instant instant) timestamp = instant;
            else if (time != null) return ApiResponse.error("Unsupported window timestamp");
        }
        return ApiResponse.success(new UpdatedWindow(rows, exactTotal ? result.getTotal() : null, more, pid, timestamp));
    }

    static List<String> parseAuditUserDisplayFields(String rawFields) {
        if (!StringUtils.hasText(rawFields)) {
            return null;
        }
        LinkedHashSet<String> requested = new LinkedHashSet<>();
        for (String candidate : rawFields.split(",")) {
            String field = candidate.trim().toLowerCase();
            if (field.isEmpty()) {
                continue;
            }
            if (!AUDIT_USER_DISPLAY_FIELDS.contains(field)) {
                throw new IllegalArgumentException("Unsupported audit user display field: " + field);
            }
            requested.add(field);
        }
        return requested.isEmpty() ? null : List.copyOf(requested);
    }

    /**
     * Get filter schema for a page.
     * When queryCode is provided, returns searchable fields from the NamedQuery's param-schema.
     * This allows the frontend to auto-generate filter panels for namedQuery-backed pages.
     */
    @GetMapping("/{pageKey}/filter-schema")
    @Operation(summary = "获取过滤器Schema", description = "返回页面的过滤字段定义，用于自动生成搜索面板")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<List<NamedQueryFieldDTO>> getFilterSchema(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "NamedQuery code") @RequestParam String queryCode) {

        log.info("Get filter schema: pageKey={}, queryCode={}", logSafe(pageKey), logSafe(queryCode));

        List<NamedQueryFieldDTO> fields = namedQueryService.getFields(queryCode);
        // Filter to searchable fields and sort by sort_order
        List<NamedQueryFieldDTO> schema = fields.stream()
                .filter(f -> Boolean.TRUE.equals(f.getSearchable()))
                .sorted(java.util.Comparator.comparingInt(f -> f.getSortOrder() != null ? f.getSortOrder() : 0))
                .toList();

        return ApiResponse.success(schema);
    }

    /**
     * Resolve the model code from a pageKey path variable.
     *
     * <p>When the DynamicController is called directly with a model code (e.g.
     * /api/dynamic/sl_price_list/list), the raw pageKey IS the model code.
     * {@link PageKeyConverter#toModelCode} would incorrectly strip the _list suffix,
     * turning "sl_price_list" into "sl_price" which does not exist.
     *
     * <p>Priority:
     * <ol>
     *   <li>Normalize hyphens → underscores and lowercase the raw pageKey.</li>
     *   <li>If a model with that exact code exists → use it.</li>
     *   <li>If a published page schema declares modelCode → use it.</li>
     *   <li>Otherwise → fall back to {@link PageKeyConverter#toModelCode} (strips suffix).</li>
     * </ol>
     */
    private String resolveModelCode(String pageKey) {
        return resolveModel(pageKey, () -> findPageSchemaQuietly(pageKey)).code();
    }

    // Only reuse a successful lookup inside this controller invocation. A miss or
    // failed lookup must still allow schema mapping and legacy suffix fallback.
    private record ResolvedModel(String code, Optional<ModelDefinition> direct) {}

    private ResolvedModel resolveModel(String pageKey, java.util.function.Supplier<PageSchemaDTO> schema) {
        return resolveModelCodeFromMapping(pageKey, () -> {
            PageSchemaDTO page = schema.get();
            return page == null ? null : page.getModelCode();
        });
    }

    private ResolvedModel resolveModelCodeFromMapping(String pageKey, java.util.function.Supplier<String> mapping) {
        String normalized = pageKey.replace("-", "_").toLowerCase();
        try {
            var direct = metaModelService.getModelDefinition(normalized);
            if (direct.isPresent()) {
                return new ResolvedModel(normalized, direct);
            }
        } catch (Exception e) {
            log.debug("Model lookup failed for normalized pageKey '{}', falling back to PageKeyConverter: {}",
                    logSafe(normalized), logSafe(e.getMessage()));
        }

        String raw = mapping.get();
        String mapped = raw == null || raw.isBlank() ? null : raw.replace("-", "_").toLowerCase();
        return new ResolvedModel(mapped != null ? mapped : PageKeyConverter.toModelCode(pageKey), Optional.empty());
    }

    private List<QueryCondition> parseFilters(String filters) {
        if (filters == null || filters.isBlank()) {
            return Collections.emptyList();
        }
        try {
            return filterMapper.readValue(filters, new TypeReference<List<QueryCondition>>() {});
        } catch (Exception e) {
            log.warn("Failed to parse filters: {}", logSafe(filters), e);
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                "Invalid filter format. Expected JSON array, e.g. [{\"fieldName\":\"status\",\"operator\":\"EQ\",\"value\":\"DRAFT\"}]");
        }
    }

    private List<QueryCondition> resolveRuntimeFilterValues(
            List<QueryCondition> conditions, String modelCode) {
        if (conditions == null || conditions.isEmpty()) {
            return conditions;
        }
        for (QueryCondition condition : conditions) {
            if (condition == null) {
                continue;
            }
            condition.setValue(resolveRuntimeFilterValue(condition.getValue(), modelCode));
            if (condition.getValues() != null && !condition.getValues().isEmpty()) {
                List<Object> resolvedValues = new ArrayList<>(condition.getValues().size());
                for (Object value : condition.getValues()) {
                    Object resolved = resolveRuntimeFilterValue(value, modelCode);
                    if ((condition.getOperator() == QueryCondition.Operator.IN
                            || condition.getOperator() == QueryCondition.Operator.NOT_IN)
                            && resolved instanceof List<?> list) {
                        resolvedValues.addAll(list);
                    } else {
                        resolvedValues.add(resolved);
                    }
                }
                condition.setValues(resolvedValues);
            }
            condition.setSubConditions(resolveRuntimeFilterValues(condition.getSubConditions(), modelCode));
        }
        return dropBlankInConditions(conditions);
    }

    /**
     * An IN / NOT_IN condition whose resolved values are all blank means "the user did
     * not select anything" (e.g. a DSL filter bound to {@code ${state.riskFilter}} before
     * the user picks a value). Treating that as a predicate would filter out every row,
     * so the condition is dropped instead — blank selection means no filtering.
     */
    static List<QueryCondition> dropBlankInConditions(List<QueryCondition> conditions) {
        if (conditions == null || conditions.isEmpty()) {
            return conditions;
        }
        List<QueryCondition> result = new ArrayList<>(conditions.size());
        for (QueryCondition condition : conditions) {
            if (condition != null
                    && (condition.getOperator() == QueryCondition.Operator.IN
                            || condition.getOperator() == QueryCondition.Operator.NOT_IN)
                    && condition.getValues() != null
                    && !condition.getValues().isEmpty()
                    && condition.getValues().stream()
                            .allMatch(value -> value == null || String.valueOf(value).isBlank())) {
                continue;
            }
            result.add(condition);
        }
        return result;
    }

    @SuppressWarnings("unchecked")
    // Resolve time on the server at query execution, independently of browser clock and zone.
    static String currentInstantFilter(Map<?, ?> spec) {
        if (spec.size() != 1 || !Boolean.TRUE.equals(spec.get("$currentInstant"))) {
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                    "$currentInstant requires a single true flag");
        }
        return java.time.Instant.now().toString();
    }

    private Object resolveRuntimeFilterValue(Object value, String modelCode) {
        if (value instanceof Map<?, ?> map && map.containsKey("$currentInstant")) {
            return currentInstantFilter(map);
        }
        if (value instanceof Map<?, ?> map && map.containsKey(RECORD_INTERNAL_ID_RESOLVER)) {
            return resolveRecordInternalId(map.get(RECORD_INTERNAL_ID_RESOLVER));
        }
        if (value instanceof Map<?, ?> map && map.containsKey(CURRENT_DEPARTMENT_OWNER_PIDS_RESOLVER)) {
            return resolveCurrentDepartmentOwnerPids(map.get(CURRENT_DEPARTMENT_OWNER_PIDS_RESOLVER));
        }
        if (value instanceof Map<?, ?> map && map.containsKey(CURRENT_SHARED_RECORD_PIDS_RESOLVER)) {
            return resolveCurrentSharedRecordPids(map.get(CURRENT_SHARED_RECORD_PIDS_RESOLVER), modelCode);
        }
        if (value instanceof List<?> list) {
            List<Object> resolved = new ArrayList<>(list.size());
            for (Object item : list) {
                resolved.add(resolveRuntimeFilterValue(item, modelCode));
            }
            return resolved;
        }
        return value;
    }

    private List<String> resolveCurrentDepartmentOwnerPids(Object resolverSpec) {
        boolean includeSubDepartments = true;
        if (resolverSpec instanceof Map<?, ?> spec
                && spec.get("includeSubDepartments") instanceof Boolean includeSub) {
            includeSubDepartments = includeSub;
        }
        return organizationService.getCurrentDepartmentUserPids(includeSubDepartments);
    }

    private List<String> resolveCurrentSharedRecordPids(Object resolverSpec, String modelCode) {
        String action = "read";
        if (resolverSpec instanceof Map<?, ?> spec && StringUtils.hasText(stringValue(spec.get("action")))) {
            action = stringValue(spec.get("action")).trim().toLowerCase();
        }
        if (!Set.of("read", "update").contains(action)) {
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                    CURRENT_SHARED_RECORD_PIDS_RESOLVER + " supports read or update only");
        }
        return recordShareService.getSharedRecordPids(
                MetaContext.getCurrentTenantId(),
                modelCode,
                MetaContext.getCurrentUserId(),
                MetaContext.getCurrentUserPid(),
                action);
    }

    private Object resolveRecordInternalId(Object resolverSpec) {
        if (!(resolverSpec instanceof Map<?, ?> spec)) {
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                    RECORD_INTERNAL_ID_RESOLVER + " requires {modelCode, recordPid}");
        }

        String modelCode = stringValue(spec.get("modelCode"));
        String recordPid = stringValue(spec.get("recordPid"));
        if (modelCode == null || modelCode.isBlank() || recordPid == null || recordPid.isBlank()) {
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                    RECORD_INTERNAL_ID_RESOLVER + " requires non-empty modelCode and recordPid");
        }

        Map<String, Object> record = dynamicDataService.getById(modelCode, recordPid);
        Object internalId = record != null ? record.get("id") : null;
        if (internalId == null) {
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                    "Record internal id not found for model " + modelCode + " pid " + recordPid);
        }
        return internalId;
    }

    private static String stringValue(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    static final int MAX_SORT_FIELDS = 5;

    /**
     * Parse sort parameters into a list of SortField.
     * <p>
     * When {@code sortFields} is provided (comma-separated "field:direction" pairs),
     * it takes precedence over the legacy single {@code sortField}/{@code sortOrder} parameters.
     * Max {@value MAX_SORT_FIELDS} fields to prevent abuse.
     *
     * @param sortFields  multi-field sort string, e.g. "created_at:desc,price:asc"
     * @param sortField   legacy single sort field
     * @param sortOrder   legacy single sort direction
     * @return parsed list of SortField (may be empty)
     */
    private List<SortField> parseSortFields(String sortFields, String sortField, String sortOrder) {
        // Multi-field sort takes precedence
        if (sortFields != null && !sortFields.isBlank()) {
            return parseMultiSortFields(sortFields);
        }
        // Fallback to legacy single-field sort
        if (sortField == null || sortField.isBlank()) {
            return Collections.emptyList();
        }
        SortField sf = SortField.builder()
                .fieldName(sortField)
                .direction("asc".equalsIgnoreCase(sortOrder) ? SortField.SortDirection.ASC : SortField.SortDirection.DESC)
                .build();
        return List.of(sf);
    }

    /**
     * Parse multi-field sort string: "field1:dir1,field2:dir2,...".
     * Validates field count and direction values.
     */
    private List<SortField> parseMultiSortFields(String sortFields) {
        String[] pairs = sortFields.split(",");
        if (pairs.length > MAX_SORT_FIELDS) {
            throw new com.auraboot.framework.meta.exception.MetaServiceException(
                    "Too many sort fields. Maximum allowed: " + MAX_SORT_FIELDS);
        }
        List<SortField> result = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (int i = 0; i < pairs.length; i++) {
            String pair = pairs[i].trim();
            if (pair.isEmpty()) {
                continue;
            }
            String[] parts = pair.split(":");
            String fieldName = parts[0].trim();
            if (fieldName.isEmpty()) {
                throw new com.auraboot.framework.meta.exception.MetaServiceException(
                        "Empty field name in sortFields at position " + (i + 1));
            }
            // Validate field name: only allow alphanumeric and underscore to prevent SQL injection
            if (!fieldName.matches("[a-zA-Z_][a-zA-Z0-9_]*")) {
                throw new com.auraboot.framework.meta.exception.MetaServiceException(
                        "Invalid sort field name: " + fieldName);
            }
            // Deduplicate: keep only the first occurrence of each field
            if (!seen.add(fieldName.toLowerCase())) {
                continue;
            }
            SortField.SortDirection direction = SortField.SortDirection.DESC;
            if (parts.length > 1) {
                String dir = parts[1].trim().toLowerCase();
                if ("asc".equals(dir)) {
                    direction = SortField.SortDirection.ASC;
                } else if (!"desc".equals(dir)) {
                    throw new com.auraboot.framework.meta.exception.MetaServiceException(
                            "Invalid sort direction '" + parts[1].trim() + "' for field '" + fieldName + "'. Must be 'asc' or 'desc'.");
                }
            }
            result.add(SortField.builder()
                    .fieldName(fieldName)
                    .direction(direction)
                    .priority(i)
                    .build());
        }
        return result;
    }
    /**
     * 根据 PID 获取单条数据
     */
    @com.auraboot.framework.openplatform.service.OpenApiEndpointCandidate(code = "dynamic.get", adapter = com.auraboot.framework.openplatform.service.OpenApiEndpointKind.RESOURCE_GET, version = "1", name = "Read record", chineseName = "读取记录")
    @GetMapping("/{pageKey}/{recordPid}")
    @Operation(summary = "获取单条数据", description = "根据记录 PID 获取单条数据")
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> getById(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "记录 PID") @PathVariable String recordPid) {
        log.info("获取单条数据: pageKey={}, recordPid={}", logSafe(pageKey), logSafe(recordPid));
        String modelCode = resolveModelCode(pageKey);
        Map<String, Object> result = dynamicDataService.getById(modelCode, recordPid);
        return ApiResponse.success(PublicRecordSanitizer.sanitizeRecord(result));
    }

    /**
     * ARCH-001: Get available actions for a specific record.
     * Returns actions filtered by: user permission + record state + platform + context.
     * Mobile Action Bar renders the top 2 (by priority) as primary buttons.
     */
    @GetMapping("/{pageKey}/{recordPid}/capabilities")
    @Operation(summary = "Get record capabilities",
            description = "Returns available actions for a record, filtered by user permissions, record state, platform, and context")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<RecordCapabilities> getRecordCapabilities(
            @Parameter(description = "Page key") @PathVariable String pageKey,
            @Parameter(description = "Record PID") @PathVariable String recordPid,
            @Parameter(description = "Platform: web or mobile") @RequestParam(defaultValue = "web") String platform,
            @Parameter(description = "Context: detail, list, or inbox") @RequestParam(defaultValue = "detail") String context) {

        log.info("Get record capabilities: pageKey={}, recordPid={}, platform={}, context={}",
                logSafe(pageKey), logSafe(recordPid), logSafe(platform), logSafe(context));
        String modelCode = resolveModelCode(pageKey);
        Long userId = MetaContext.getCurrentUserId();

        RecordCapabilities capabilities = recordCapabilityService.getRecordCapabilities(
                modelCode, recordPid, platform, context, userId);
        return ApiResponse.success(capabilities);
    }

    /**
     * Records a direct (non-command-pipeline) write into ab_command_audit_log.
     * The dynamic CRUD REST surface predates the command pipeline and still
     * bypasses its stages (SoD, idempotency, state guards); until it is
     * migrated to synthesized commands, this wrapper keeps the write surface
     * auditable — who wrote what to which model, and whether it succeeded.
     * {@code phaseReached="direct"} marks the legacy path in the audit row.
     */
    private <T> T auditedDirectWrite(String operation, String pageKey, Object payloadSummary,
                                      java.util.function.Supplier<T> write) {
        if (synthesizedDynamicWrites && synthesizedCommandExecutor != null && dynamicWriteCommandSeedService != null) {
            return executeAsSynthesizedCommand(operation, pageKey, (Map<String, Object>) payloadSummary);
        }
        long start = System.currentTimeMillis();
        // Audited payload stays bounded: batch lists are summarized to a count.
        Map<String, Object> requestPayload = auditViewOf(payloadSummary);
        try {
            T result = write.get();
            recordDirectWriteAudit(operation, requestPayload, true, null, start);
            return result;
        } catch (RuntimeException e) {
            recordDirectWriteAudit(operation, requestPayload, false, String.valueOf(e.getMessage()), start);
            throw e;
        }
    }

    /**
     * Flag-on path: route the write through the command pipeline as a
     * model-bound {@code dynamic.operation.model} command (seeded per tenant on first use).
     * The pipeline then owns permissions (handler-owned invocation
     * authorization re-derives model.{pageKey}.{op} server-side), SoD,
     * idempotency, state guards, events and auditing. Payload must carry
     * pageKey/modelCode plus the operation-specific inputs the handler reads.
     */
    @SuppressWarnings("unchecked")
    private <T> T executeAsSynthesizedCommand(String operation, String pageKey, Map<String, Object> synthPayload) {
        String commandCode = dynamicWriteCommandSeedService.ensureSeeded(operation, (String) synthPayload.get("modelCode"));
        com.auraboot.framework.meta.dto.CommandExecuteRequest request =
                new com.auraboot.framework.meta.dto.CommandExecuteRequest();
        request.setPayload(synthPayload);
        request.setOperationType(operation.contains("create") ? "CREATE" : operation.contains("update") ? "UPDATE" : "DELETE");
        Object recordPid = synthPayload.get("recordPid");
        if (recordIdCarryingOperations().contains(operation)) {
            request.setTargetRecordId(recordPid instanceof String rp ? rp : null);
        }
        Object result = synthesizedCommandExecutor.execute(commandCode, request);
        // The pipeline returns CommandExecuteResult; unwrap the payload so each
        // endpoint's declared return type holds (Map for single-record writes,
        // DynamicBatchResponse for batches, Void for deletes).
        if (result instanceof com.auraboot.framework.meta.dto.CommandExecuteResult cer) {
            if (!"completed".equals(cer.getPhaseReached())) {
                throw new com.auraboot.framework.exception.BusinessException("Dynamic write did not complete: " + operation);
            }
            Object data = cer.getData();
            if (operation.equals("dynamic.delete") || operation.equals("dynamic.batch_delete")) return null;
            if (operation.equals("dynamic.batch_create") || operation.equals("dynamic.batch_update")) {
                Object batch = cer.getData() == null ? null : cer.getData().get("pluginResult");
                if (batch instanceof DynamicBatchResponse response) return (T) response;
                if (batch instanceof Map<?, ?>) return (T) filterMapper.convertValue(batch, DynamicBatchResponse.class);
                throw new com.auraboot.framework.exception.BusinessException("Dynamic batch result is unavailable");
            }
            return data == null ? null : (T) data;
        }
        return (T) result;
    }

    private static java.util.Set<String> recordIdCarryingOperations() {
        return java.util.Set.of("dynamic.update", "dynamic.delete");
    }

    private static Map<String, Object> auditViewOf(Object payloadSummary) {
        if (!(payloadSummary instanceof Map<?, ?> raw)) {
            return Map.of("summary", String.valueOf(payloadSummary));
        }
        Map<String, Object> view = new java.util.LinkedHashMap<>();
        for (Map.Entry<?, ?> e : raw.entrySet()) {
            if (e.getValue() instanceof List<?> list) {
                view.put(String.valueOf(e.getKey()), Map.of("count", list.size()));
            } else if (e.getValue() != null) {
                view.put(String.valueOf(e.getKey()), e.getValue());
            }
        }
        return view;
    }

    /**
     * Best-effort: audit recording must never break the write it observes
     * (same philosophy as {@code CommandEffectExecutor.saveAuditLog}'s own
     * failure handling, and safe in contexts without an initialized
     * MetaContext, e.g. unit tests).
     */
    private void recordDirectWriteAudit(String operation, Map<String, Object> requestPayload,
                                        boolean success, String errorMessage, long start) {
        try {
            commandEffectExecutor.saveAuditLog(
                    com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId(),
                    operation, null,
                    com.auraboot.framework.application.tenant.MetaContext.getCurrentUserId(),
                    requestPayload, success ? Map.of("success", true) : null, success, errorMessage,
                    System.currentTimeMillis() - start, "direct", null);
        } catch (Exception auditFailure) {
            log.warn("Direct-write audit recording failed for {}: {}", operation, auditFailure.getMessage());
        }
    }

    /**
     * 创建数据
     */
    @com.auraboot.framework.openplatform.service.OpenApiEndpointCandidate(code = "dynamic.create", adapter = com.auraboot.framework.openplatform.service.OpenApiEndpointKind.RESOURCE_CREATE, version = "1", name = "Create record", chineseName = "创建记录")
    @PostMapping("/{pageKey}/create")
    @Operation(summary = "创建数据", description = "根据页面定义创建新数据")
    @RequirePermission("model.{pageKey}.create")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Object> create(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody Map<String, Object> data) {
        log.info("创建数据: {}", logSafe(pageKey));
        String modelCode = resolveModelCode(pageKey);
        Map<String, Object> synthPayload = new java.util.HashMap<>();
        synthPayload.put("data", new java.util.HashMap<>(data));
        synthPayload.put("pageKey", pageKey);
        synthPayload.put("modelCode", modelCode);
        Map<String, Object> result = auditedDirectWrite("dynamic.create", pageKey, synthPayload,
                () -> dynamicDataService.create(modelCode, data));
        return ApiResponse.success(PublicRecordSanitizer.sanitizeRecord(result));
    }

    /**
     * 创建数据（兼容路由）
     * 支持 POST /api/dynamic/{pageKey} 格式
     */
    @PostMapping("/{pageKey}")
    @Operation(summary = "创建数据（兼容）", description = "根据页面定义创建新数据（兼容旧DSL格式）")
    @RequirePermission("model.{pageKey}.create")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Object> createCompat(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody Map<String, Object> data) {
        return create(pageKey, data);
    }

    /**
     * 更新数据
     */
    @com.auraboot.framework.openplatform.service.OpenApiEndpointCandidate(code = "dynamic.update", adapter = com.auraboot.framework.openplatform.service.OpenApiEndpointKind.RESOURCE_UPDATE, version = "1", name = "Update record", chineseName = "修改记录")
    @PutMapping("/{pageKey}/{recordPid}")
    @Operation(summary = "更新数据", description = "根据页面定义更新数据")
    @RequirePermission("model.{pageKey}.update")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> update(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "记录 PID") @PathVariable String recordPid,
            @RequestBody Map<String, Object> data,
            @Parameter(description = "客户端持有的乐观锁版本号(可选)")
            @RequestHeader(value = "X-Base-Record-Version", required = false) Long baseRecordVersion) {
        log.info("更新数据: pageKey={}, recordPid={}", logSafe(pageKey), logSafe(recordPid));
        if (baseRecordVersion != null && !data.containsKey("_expectedVersion")) {
            // Translate the header precondition into the payload token the
            // service compare-and-swap path already consumes. Offline replay
            // (mobile) sends this header instead of mutating its queued body.
            data.put("_expectedVersion", baseRecordVersion);
        }
        String modelCode = resolveModelCode(pageKey);
        Map<String, Object> synthPayload = new java.util.HashMap<>();
        synthPayload.put("data", new java.util.HashMap<>(data));
        synthPayload.put("pageKey", pageKey);
        synthPayload.put("modelCode", modelCode);
        synthPayload.put("recordPid", recordPid);
        Map<String, Object> result = auditedDirectWrite("dynamic.update", pageKey, synthPayload,
                () -> dynamicDataService.update(modelCode, recordPid, data));
        return ApiResponse.success(PublicRecordSanitizer.sanitizeRecord(result));
    }

    /**
     * 删除数据
     */
    @com.auraboot.framework.openplatform.service.OpenApiEndpointCandidate(code = "dynamic.delete", adapter = com.auraboot.framework.openplatform.service.OpenApiEndpointKind.RESOURCE_DELETE, version = "1", name = "Delete record", chineseName = "删除记录")
    @DeleteMapping("/{pageKey}/{recordPid}")
    @Operation(summary = "删除数据", description = "根据页面定义删除数据")
    @RequirePermission("model.{pageKey}.delete")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Void> delete(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "记录 PID") @PathVariable String recordPid) {
        log.info("删除数据: pageKey={}, recordPid={}", logSafe(pageKey), logSafe(recordPid));
        String modelCode = resolveModelCode(pageKey);
        auditedDirectWrite("dynamic.delete", pageKey,
                Map.of("pageKey", pageKey, "modelCode", modelCode, "recordPid", recordPid),
                () -> {
                    dynamicDataService.delete(modelCode, recordPid);
                    return null;
                });
        return ApiResponse.success(null);
    }

    /**
     * 批量创建数据
     */
    @PostMapping("/{pageKey}/batch")
    @Operation(summary = "批量创建数据", description = "根据页面定义批量创建数据")
    @RequirePermission("model.{pageKey}.create")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<DynamicBatchResponse> batchCreate(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody List<Map<String, Object>> dataList) {
        if (dataList.size() > MAX_BATCH_SIZE) {
            return ApiResponse.error("Batch size " + dataList.size() + " exceeds maximum " + MAX_BATCH_SIZE);
        }
        log.info("批量创建数据: {}, 数量: {}", logSafe(pageKey), dataList.size());
        String modelCode = resolveModelCode(pageKey);
        DynamicBatchResponse result = auditedDirectWrite("dynamic.batch_create", pageKey,
                Map.of("pageKey", pageKey, "modelCode", modelCode, "dataList", dataList),
                () -> dynamicDataService.batchCreate(modelCode, dataList));
        return ApiResponse.success(PublicRecordSanitizer.sanitizeBatch(result));
    }

    /**
     * 批量更新数据
     */
    @PutMapping("/{pageKey}/batch")
    @Operation(summary = "批量更新数据", description = "根据页面定义批量更新数据")
    @RequirePermission("model.{pageKey}.update")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<DynamicBatchResponse> batchUpdate(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody List<Map<String, Object>> dataList) {
        if (dataList.size() > MAX_BATCH_SIZE) {
            return ApiResponse.error("Batch size " + dataList.size() + " exceeds maximum " + MAX_BATCH_SIZE);
        }
        log.info("批量更新数据: {}, 数量: {}", logSafe(pageKey), dataList.size());
        String modelCode = resolveModelCode(pageKey);
        DynamicBatchResponse result = auditedDirectWrite("dynamic.batch_update", pageKey,
                Map.of("pageKey", pageKey, "modelCode", modelCode, "dataList", dataList),
                () -> dynamicDataService.batchUpdate(modelCode, dataList));
        return ApiResponse.success(PublicRecordSanitizer.sanitizeBatch(result));
    }

    /**
     * 批量删除数据
     */
    @DeleteMapping("/{pageKey}/batch")
    @Operation(summary = "批量删除数据", description = "根据页面定义批量删除数据")
    @RequirePermission("model.{pageKey}.delete")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Void> batchDelete(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody List<String> recordPids) {
        if (recordPids.size() > MAX_BATCH_SIZE) {
            return ApiResponse.error("Batch size " + recordPids.size() + " exceeds maximum " + MAX_BATCH_SIZE);
        }
        log.info("批量删除数据: pageKey={}, count={}", logSafe(pageKey), recordPids.size());
        String modelCode = resolveModelCode(pageKey);
        auditedDirectWrite("dynamic.batch_delete", pageKey,
                Map.of("pageKey", pageKey, "modelCode", modelCode, "recordPids", recordPids),
                () -> {
                    dynamicDataService.batchDelete(modelCode, recordPids);
                    return null;
                });
        return ApiResponse.success(null);
    }

    /**
     * 验证数据
     */
    @PostMapping("/{pageKey}/validate")
    @Operation(summary = "验证数据", description = "根据页面定义验证数据")
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> validate(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody Map<String, Object> data) {
        log.info("验证数据: {}", logSafe(pageKey));
        
        // 转换为新的接口调用
        String modelCode = resolveModelCode(pageKey);
        ValidationContext context = ValidationContext.CREATE;
        
        ValidationResult result = dynamicDataService.validate(modelCode, data, context);
        
        // 转换为旧格式返回
        Map<String, Object> legacyResult = Map.of(
            "valid", result.getValid(),
            "errors", result.getErrors() != null ? result.getErrors() : Collections.emptyList()
        );
        
        return ApiResponse.success(legacyResult);
    }

    /**
     * 获取字段选项
     */
    @GetMapping("/{pageKey}/field-options/{fieldName}")
    @Operation(summary = "获取字段选项", description = "获取指定字段的选项列表")
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<List<Map<String, Object>>> getFieldOptions(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "字段名称") @PathVariable String fieldName,
            @Parameter(description = "搜索关键词") @RequestParam(required = false) String keyword) {
        log.info("获取字段选项: {} - {}", logSafe(pageKey), logSafe(fieldName));
        
        // 转换为新的接口调用
        String modelCode = resolveModelCode(pageKey);
        FieldOptionRequest request = FieldOptionRequest.builder()
                .keyword(keyword)
                .limit(50)
                .build();
        
        List<FieldOption> options = dynamicDataService.getFieldOptions(modelCode, fieldName, request);
        
        // 转换为旧格式返回
        List<Map<String, Object>> legacyResult = options.stream()
                .map(option -> Map.of(
                    "value", option.getValue(),
                    "label", option.getLabel(),
                    "disabled", option.getDisabled()
                ))
                .toList();
        
        return ApiResponse.success(legacyResult);
    }

    /**
     * 执行自定义查询
     */
    @PostMapping("/{pageKey}/query/{queryName}")
    @Operation(summary = "执行自定义查询", description = "执行页面定义的自定义查询")
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<List<Map<String, Object>>> executeCustomQuery(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "查询名称") @PathVariable String queryName,
            @RequestBody(required = false) Map<String, Object> queryParams) {
        log.info("执行自定义查询: {} - {}", logSafe(pageKey), logSafe(queryName));
        String modelCode = resolveModelCode(pageKey);
        List<Map<String, Object>> result = dynamicDataService.executeCustomQuery(modelCode, queryName, queryParams);
        return ApiResponse.success(PublicRecordSanitizer.sanitizeRecords(result));
    }

    /**
     * 执行自定义操作
     */
    @PostMapping("/{pageKey}/action/{actionName}")
    @Operation(summary = "执行自定义操作", description = "执行页面定义的自定义操作")
    @RequirePermission("model.{pageKey}.update")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> executeCustomAction(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "操作名称") @PathVariable String actionName,
            @RequestBody(required = false) Map<String, Object> actionParams) {
        log.info("执行自定义操作: {} - {}", logSafe(pageKey), logSafe(actionName));
        
        // 转换为新的接口调用
        String modelCode = resolveModelCode(pageKey);
        ActionExecutionResult result = dynamicDataService.executeCustomAction(modelCode, actionName, actionParams);
        
        // 转换为旧格式返回
        Map<String, Object> legacyResult = Map.of(
            "success", result.getSuccess(),
            "message", result.getMessage() != null ? result.getMessage() : "",
            "data", result.getResultData() != null ? result.getResultData() : Collections.emptyMap()
        );
        
        return ApiResponse.success(legacyResult);
    }

    /**
     * 导出数据（JSON响应，包含下载URL）
     */
    @PostMapping("/{pageKey}/export")
    @Operation(summary = "导出数据", description = "根据页面定义导出数据")
    // Read is the default. Models can additionally require an explicit export grant.
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> exportData(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Valid @RequestBody DynamicDataExportRequest exportParams) {
        log.info("导出数据: {}", logSafe(pageKey));

        // Parse export params
        String modelCode = resolveModelCode(pageKey);
        ExportProfile profile = exportProfileResolver.requireEnabled(modelCode);
        if (profile.isRequireExportPermission()) {
            Long actor = MetaContext.exists() ? MetaContext.getCurrentUserId() : null;
            if (actor == null || !userPermissionService.hasPermission(actor, "model." + modelCode + ".export")) {
                throw new org.springframework.security.access.AccessDeniedException("Model export permission required");
            }
        }
        DataExportRequest.ExportFormat format = parseExportFormat(exportParams.getFormat());
        if (!profile.getScopes().contains(exportParams.getScope())) {
            throw new com.auraboot.framework.exception.BusinessException(
                    "Export scope is not allowed by profile: " + exportParams.getScope());
        }
        if (!profile.getFormats().contains(format)) {
            throw new com.auraboot.framework.exception.BusinessException(
                    "Export format is not allowed by profile: " + format);
        }
        List<QueryCondition> conditions = null;
        String keyword = null;

        // Parse conditions from frontend filters.
        List<DynamicDataExportRequest.Condition> conditionsList = exportParams.getConditions();
        if (conditionsList != null) {
            conditions = new java.util.ArrayList<>();
            for (DynamicDataExportRequest.Condition condition : conditionsList) {
                String field = condition.getField();
                String op = condition.getOperator();
                Object val = resolveRuntimeFilterValue(condition.getValue(), modelCode);
                if (field != null && op != null) {
                    try {
                        QueryCondition.Operator operator = QueryCondition.Operator.fromCode(op);
                        if (operator == null) {
                            throw new IllegalArgumentException("Unsupported operator: " + op);
                        }
                        QueryCondition.QueryConditionBuilder conditionBuilder = QueryCondition.builder()
                                .fieldName(field)
                                .operator(operator)
                                .value(val);
                        if ((operator == QueryCondition.Operator.IN
                                || operator == QueryCondition.Operator.NOT_IN
                                || operator == QueryCondition.Operator.BETWEEN)
                                && val instanceof List<?> values) {
                            conditionBuilder.values(flattenResolvedValues(values));
                        }
                        conditions.add(conditionBuilder.build());
                    } catch (IllegalArgumentException e) {
                        throw new com.auraboot.framework.exception.BusinessException(
                                "Invalid export filter operator: " + op);
                    }
                }
            }
            if (conditions.isEmpty()) conditions = null;
        }
        if (exportParams.getKeyword() != null && !exportParams.getKeyword().isBlank()) {
            keyword = exportParams.getKeyword().trim();
        }

        if (exportParams.getScope() == DynamicDataExportRequest.Scope.selected) {
            if (exportParams.getSelectedPids() == null || exportParams.getSelectedPids().isEmpty()) {
                return ApiResponse.error("Selected export requires at least one record");
            }
            if (conditions == null) conditions = new ArrayList<>();
            conditions.add(QueryCondition.builder()
                    .fieldName("pid")
                    .operator(QueryCondition.Operator.IN)
                    .values(new ArrayList<>(new LinkedHashSet<>(exportParams.getSelectedPids())))
                    .build());
        } else if (exportParams.getSelectedPids() != null && !exportParams.getSelectedPids().isEmpty()) {
            return ApiResponse.error("Filtered export cannot include selected record ids");
        }

        DataExportRequest request = DataExportRequest.builder()
                .format(format)
                .fields(exportProfileResolver.resolveFields(profile, exportParams.getFields()))
                .conditions(conditions)
                .keyword(keyword)
                .includeHeader(true)
                .build();

        ExportResult result = dynamicDataService.exportData(modelCode, request);

        if (!result.getSuccess()) {
            return ApiResponse.error(result.getErrorMessage() != null ? result.getErrorMessage() : "导出失败");
        }

        ExportTaskDTO task = exportTaskService.registerModelExport(
                modelCode, profile.getCode(), request, result);
        String downloadUrl = "/api/dynamic/" + pageKey + "/exports/" + task.getPid() + "/download";

        Map<String, Object> legacyResult = Map.of(
            "success", true,
            "downloadUrl", downloadUrl,
            "recordCount", result.getRecordCount() != null ? result.getRecordCount() : 0L
        );

        return ApiResponse.success(legacyResult);
    }

    private static DataExportRequest.ExportFormat parseExportFormat(Object formatObj) {
        if (formatObj == null) return DataExportRequest.ExportFormat.EXCEL;
        String formatStr = formatObj.toString().trim().toLowerCase(java.util.Locale.ROOT);
        return switch (formatStr) {
            case "csv" -> DataExportRequest.ExportFormat.CSV;
            case "json" -> DataExportRequest.ExportFormat.JSON;
            case "xlsx", "excel" -> DataExportRequest.ExportFormat.EXCEL;
            default -> DataExportRequest.ExportFormat.EXCEL;
        };
    }

    private static List<Object> flattenResolvedValues(List<?> values) {
        List<Object> flattened = new ArrayList<>();
        for (Object value : values) {
            if (value instanceof List<?> nested) {
                flattened.addAll(flattenResolvedValues(nested));
            } else {
                flattened.add(value);
            }
        }
        return flattened;
    }

    /**
     * 下载导出文件
     */
    @GetMapping("/{pageKey}/exports/{taskPid}/download")
    @Operation(summary = "下载导出文件", description = "下载当前用户仍有权限领取的导出产物")
    // Gated by read — see exportData above (export = packaging readable data).
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public void downloadExport(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "任务PID") @PathVariable String taskPid,
            HttpServletResponse response) throws java.io.IOException {
        String modelCode = resolveModelCode(pageKey);
        ExportTaskService.ExportArtifactDownload artifact =
                exportTaskService.openModelArtifact(taskPid, modelCode);
        if (artifact == null) {
            response.sendError(HttpServletResponse.SC_NOT_FOUND, "文件不存在");
            return;
        }

        String extension = artifact.extension().replaceFirst("^\\.", "");
        String fileName = pageKey + "_export." + extension;
        String encodedFileName = java.net.URLEncoder.encode(fileName, java.nio.charset.StandardCharsets.UTF_8)
                .replace("+", "%20");

        response.setContentType(exportContentType(extension));
        response.setContentLengthLong(artifact.size());
        response.setHeader("Content-Disposition", "attachment; filename=\"" + fileName + "\"; filename*=UTF-8''" + encodedFileName);
        response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");

        try (java.io.InputStream is = artifact.content();
             java.io.OutputStream os = response.getOutputStream()) {
            byte[] buffer = new byte[8192];
            int bytesRead;
            while ((bytesRead = is.read(buffer)) != -1) {
                os.write(buffer, 0, bytesRead);
            }
            os.flush();
        }

    }

    private static String exportContentType(String extension) {
        return switch (extension) {
            case "csv" -> "text/csv;charset=UTF-8";
            case "json" -> "application/json";
            case "xml" -> "application/xml";
            default -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        };
    }

    /**
     * 导入数据
     */
    @PostMapping("/{pageKey}/import")
    @Operation(summary = "导入数据", description = "根据页面定义导入数据")
    @RequirePermission("model.{pageKey}.import")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> importData(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody(required = false) Map<String, Object> importParams) {
        throw new com.auraboot.framework.exception.BusinessException(
                "Legacy dynamic import is disabled; use a command-bound ImportProfile");
    }

    /**
     * 获取统计信息
     */
    @PostMapping("/{pageKey}/stats")
    @Operation(summary = "获取统计信息", description = "获取页面数据的统计信息")
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<Map<String, Object>> getStats(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody(required = false) Map<String, Object> statsParams) {
        log.info("获取统计信息: {}", logSafe(pageKey));
        
        // 转换为新的接口调用
        String modelCode = resolveModelCode(pageKey);
        Map<String, Object> result = dynamicDataService.getStats(modelCode, statsParams != null ? statsParams : Collections.emptyMap());
        return ApiResponse.success(result);
    }

    /**
     * 获取关联数据
     */
    @GetMapping("/{pageKey}/{recordPid}/relations/{relationName}")
    @Operation(summary = "获取关联数据", description = "获取指定记录的关联数据")
    @RequirePermission("model.{pageKey}.read")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<List<Map<String, Object>>> getRelationData(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @Parameter(description = "记录 PID") @PathVariable String recordPid,
            @Parameter(description = "关联名称") @PathVariable String relationName) {
        log.info("获取关联数据: pageKey={}, recordPid={}, relationName={}",
                logSafe(pageKey), logSafe(recordPid), logSafe(relationName));
        
        // 转换为新的接口调用
        String modelCode = resolveModelCode(pageKey);
        List<Map<String, Object>> result = dynamicDataService.getRelationData(modelCode, recordPid, relationName, Collections.emptyMap());
        return ApiResponse.success(PublicRecordSanitizer.sanitizeRecords(result));
    }

    /**
     * GAP-004: Rich metadata endpoint for mobile apps, external integrations,
     * and the AI modeling assistant.
     *
     * Returns model fields with type info and enum options (for DICT fields),
     * the full DSL page schema, current user's CRUD permissions, and which
     * view types are configured in the page schema.
     */
    @GetMapping("/{pageKey}/meta")
    @Operation(summary = "Rich page metadata for mobile/external integrations",
            description = "Returns model fields, DSL schema, user permissions, and available view types for a page")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<PageMetaResponse> getMeta(
            @Parameter(description = "页面Key") @PathVariable String pageKey) {

        log.info("Get rich meta: pageKey={}", logSafe(pageKey));
        PageSchemaDTO pageSchema = findPageSchemaQuietly(pageKey);
        var resolved = resolveModel(pageKey, () -> pageSchema);
        String modelCode = resolved.code();

        // 1. Resolve model definition
        Optional<ModelDefinition> modelOpt = resolved.direct().or(() -> metaModelService.getModelDefinition(modelCode));
        if (modelOpt.isEmpty()) {
            if (isSchemaOnlyPage(pageSchema)) {
                return ApiResponse.success(schemaOnlyMeta(pageKey, pageSchema, modelCode));
            }
            return ApiResponse.error("Model not found: " + modelCode);
        }
        ModelDefinition model = modelOpt.get();

        // 2. Build field descriptors
        List<PageMetaResponse.FieldMeta> fieldMetas = buildFieldMetas(modelCode, model);

        // 3. Page schema (may be null for models without explicit page definition)
        Map<String, Object> schemaJson = schemaJson(pageSchema);
        List<String> availableViews = new ArrayList<>(List.of("table")); // default
        if (pageSchema != null) {
            availableViews = deriveAvailableViews(pageSchema);
        }

        // 4. Permissions — check programmatically using resolved codes
        PageMetaResponse.Permissions permissions = resolvePermissions(pageKey, model);

        return ApiResponse.success(PageMetaResponse.builder()
                .pageKey(pageKey)
                .modelCode(modelCode)
                .title(model.getDisplayName() != null ? model.getDisplayName() : model.getCode())
                .fields(fieldMetas)
                .schema(schemaJson)
                .permissions(permissions)
                .availableViews(availableViews)
                .build());
    }

    /** Build FieldMeta list from model definition, resolving dict options where available. */
    private List<PageMetaResponse.FieldMeta> buildFieldMetas(String modelCode, ModelDefinition model) {
        if (model.getFields() == null) return Collections.emptyList();

        List<PageMetaResponse.FieldMeta> result = new ArrayList<>();
        for (FieldDefinition field : model.getFields()) {
            List<PageMetaResponse.OptionItem> options = null;

            // For DICT and ENUM fields try to resolve options via DynamicDataService
            String dataType = field.getDataType();
            if (dataType != null && (dataType.equalsIgnoreCase("dict")
                    || dataType.equalsIgnoreCase("enum"))) {
                try {
                    FieldOptionRequest optionReq = FieldOptionRequest.builder().limit(500).build();
                    List<FieldOption> rawOptions = dynamicDataService.getFieldOptions(modelCode, field.getCode(), optionReq);
                    if (rawOptions != null && !rawOptions.isEmpty()) {
                        options = rawOptions.stream()
                                .map(o -> PageMetaResponse.OptionItem.builder()
                                        .value(o.getValue() != null ? o.getValue().toString() : null)
                                        .label(o.getLabel())
                                        .build())
                                .toList();
                    }
                } catch (Exception e) {
                    log.debug("Could not resolve options for field={}.{}: {}",
                            logSafe(modelCode), logSafe(field.getCode()), logSafe(e.getMessage()));
                }
            }

            result.add(PageMetaResponse.FieldMeta.builder()
                    .code(field.getCode())
                    .displayName(field.getDisplayName() != null ? field.getDisplayName() : field.getCode())
                    .fieldType(dataType)
                    .required(field.isRequired())
                    .options(options)
                    .build());
        }
        return result;
    }

    /**
     * Derive available view types from page schema by scanning top-level blocks for
     * recognized view-type indicators (table, kanban, calendar, gallery, gantt, tree).
     */
    private List<String> deriveAvailableViews(PageSchemaDTO pageSchema) {
        Set<String> views = new LinkedHashSet<>();
        views.add("table"); // TABLE is always available

        try {
            List<Object> blocksList = pageSchema.getBlocks();
            if (blocksList == null) return new ArrayList<>(views);

            Object blocksObj = blocksList;
            if (blocksObj instanceof List<?> blockList) {
                for (Object block : blockList) {
                    if (block instanceof Map<?, ?> blockMap) {
                        Object bt = blockMap.get("blockType");
                        if (bt instanceof String blockType) {
                            switch (blockType.toLowerCase()) {
                                case "kanban" -> views.add("kanban");
                                case "calendar" -> views.add("calendar");
                                case "gallery" -> views.add("gallery");
                                case "gantt" -> views.add("gantt");
                                case "tree" -> views.add("tree");
                                default -> {} // table → TABLE already included
                            }
                        }
                    }
                }
            }
        } catch (Exception e) {
            log.debug("Could not derive view types from schema: {}", logSafe(e.getMessage()));
        }

        return new ArrayList<>(views);
    }

    /** Check current user's CRUD+export permissions for a given pageKey. */
    private PageMetaResponse.Permissions resolvePermissions(String pageKey, ModelDefinition model) {
        Long userId = MetaContext.getCurrentUserId();
        if (userId == null) {
            return PageMetaResponse.Permissions.builder()
                    .canCreate(false).canUpdate(false).canDelete(false).canExport(false)
                    .build();
        }

        String permissionModelCode = PageKeyConverter.toModelCode(pageKey);
        boolean canRead   = userPermissionService.hasPermission(userId, "model." + permissionModelCode + ".read");
        boolean canCreate = userPermissionService.hasPermission(userId, "model." + permissionModelCode + ".create");
        boolean canUpdate = userPermissionService.hasPermission(userId, "model." + permissionModelCode + ".update");
        boolean canDelete = userPermissionService.hasPermission(userId, "model." + permissionModelCode + ".delete");
        boolean restricted = model != null && ExportProfileResolver.requiresExportPermission(model);
        String exportModel = restricted ? model.getCode() : permissionModelCode;
        boolean canExport = userPermissionService.hasPermission(userId, "model." + exportModel + ".export");

        return PageMetaResponse.Permissions.builder()
                .canCreate(canCreate)
                .canUpdate(canUpdate)
                .canDelete(canDelete)
                .canExport(restricted ? canRead && canExport : canRead || canExport)
                .build();
    }

    @GetMapping("/{pageKey}/metadata")
    @Operation(summary = "获取页面元数据", description = "根据模型元数据返回页面基础字段信息")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<Map<String, Object>> getPageMetadata(
            @Parameter(description = "页面Key") @PathVariable String pageKey) {
        log.info("获取页面元数据: {}", logSafe(pageKey));

        var resolved = resolveModel(pageKey, () -> findPageSchemaQuietly(pageKey));
        String modelCode = resolved.code();
        Optional<ModelDefinition> modelOpt = resolved.direct().or(() -> metaModelService.getModelDefinition(modelCode));
        if (modelOpt.isEmpty()) {
            return ApiResponse.error("模型不存在: " + modelCode);
        }

        ModelDefinition model = modelOpt.get();
        List<Map<String, Object>> fields = model.getFields() == null
                ? Collections.emptyList()
                : model.getFields().stream()
                .map(field -> {
                    Map<String, Object> fieldMeta = new java.util.LinkedHashMap<>();
                    fieldMeta.put("code", field.getCode());
                    fieldMeta.put("name", field.getName());
                    fieldMeta.put("displayName", field.getDisplayName());
                    fieldMeta.put("columnName", field.getColumnName());
                    fieldMeta.put("dataType", field.getDataType());
                    fieldMeta.put("required", field.getRequired());
                    fieldMeta.put("primaryKey", field.getPrimaryKey());
                    fieldMeta.put("unique", field.getUnique());
                    fieldMeta.put("displayField", field.getDisplayField());
                    fieldMeta.put("sortOrder", field.getSortOrder());
                    return fieldMeta;
                })
                .toList();

        Map<String, Object> legacyResult = new java.util.LinkedHashMap<>();
        legacyResult.put("pageKey", pageKey);
        legacyResult.put("modelCode", modelCode);
        legacyResult.put("modelName", model.getDisplayName() != null ? model.getDisplayName() : model.getCode());
        legacyResult.put("tableName", model.getTableName());
        legacyResult.put("fields", fields);
        // Publish only the declared business title field; record values still use the
        // permission-scoped, sanitized record endpoint.
        Object titleField = model.getExtension() == null ? null : model.getExtension().get("titleField");
        if (titleField instanceof String titleCode && fields.stream().anyMatch(field -> titleCode.equals(field.get("code")))) {
            legacyResult.put("titleField", titleCode);
        }

        return ApiResponse.success(legacyResult);
    }

    /**
     * Get field metadata for rendering (extension, dictCode, refTarget, etc.)
     *
     * This endpoint provides field-level metadata needed by detail/form page renderers
     * to correctly display rich text, attachments, ratings, color pickers, etc.
     * Uses model-level read permission (not management permission).
     */
    @Autowired
    private com.auraboot.framework.tenant.service.TenantPreferenceService tenantPreferences;
    @org.springframework.beans.factory.annotation.Autowired
    private RuntimeAccessReads runtimeInputs;


    public record ListMetadata(List<com.auraboot.framework.meta.dto.MetaFieldDTO> fields,
                               com.fasterxml.jackson.databind.JsonNode recoveryPolicy) {}

    @GetMapping("/{pageKey}/list-metadata")
    @Operation(summary = "Load display fields and the current tenant's editor recovery policy")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<ListMetadata> getListMetadata(@PathVariable String pageKey) {
        var fields = getFieldMeta(pageKey).getData();
        if (fields == null) return ApiResponse.error("Cannot load list fields");
        Long tenant = MetaContext.getCurrentTenantId();
        String key = "authoring.recovery.policy";
        java.util.function.Supplier<com.fasterxml.jackson.databind.JsonNode> load = () -> {
            var value = tenantPreferences.getPreference(tenant, key);
            return value == null ? com.fasterxml.jackson.databind.node.NullNode.getInstance() : value;
        };
        var policy = runtimeInputs == null ? load.get()
                : runtimeInputs.lookup(tenant, key, RuntimeAccessReads.Input.PREFERENCE, load);
        return ApiResponse.success(new ListMetadata(fields, policy.deepCopy()));
    }

    @Autowired
    private com.auraboot.framework.view.service.SavedViewService savedViews;
    @Autowired
    private com.auraboot.framework.view.service.SavedViewChipPinService savedPins;

    public record ListInitialization(ListMetadata metadata,
            com.auraboot.framework.view.controller.SavedViewController.ViewInitialization views) {}

    @GetMapping("/{pageKey}/list-initial")
    @Operation(summary = "Load model display metadata and saved view settings in one snapshot")
    @RequirePermission("model.{pageKey}.read")
    @org.springframework.transaction.annotation.Transactional(readOnly = true,
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ApiResponse<ListInitialization> initializeModelList(@PathVariable String pageKey,
            @RequestParam(required = false) String viewPageKey,
            @RequestParam(defaultValue = "false") boolean includePins,
            jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        Long actor = MetaContext.getCurrentUserId();
        if (actor == null || !userPermissionService.hasPermission(actor,
                com.auraboot.framework.permission.constants.MetaPermission.VIEW_READ)) {
            throw new org.springframework.security.access.AccessDeniedException("Saved view read permission required");
        }
        return loadListSettings(pageKey, viewPageKey, includePins);
    }

    private ApiResponse<ListInitialization> loadListSettings(String pageKey, String viewPageKey, boolean includePins) {
        var metadata = getListMetadata(pageKey).getData();
        if (metadata == null) return ApiResponse.error("Cannot load list metadata");
        var selection = savedViews.selection(pageKey, viewPageKey);
        var views = new com.auraboot.framework.view.controller.SavedViewController.ViewInitialization(
                selection.accessible(), selection.selected(),
                includePins ? savedPins.listEffectivePins(pageKey, viewPageKey) : List.of());
        return ApiResponse.success(new ListInitialization(metadata, views));
    }

    @Autowired
    private com.auraboot.framework.meta.cache.RuntimePageDefinitions runtimePages;
    @Autowired
    private com.auraboot.framework.i18n.util.I18nLocaleResolver locales;

    public record PageListInitialization(PageSchemaDTO page, ListInitialization settings,
            List<com.auraboot.framework.meta.dto.DictDataResult> dictionaries, InitialRows initialRows) {}

    public record InitialRows(String model, String fields, String sortField, String sortOrder,
                              PaginationResult<Map<String,Object>> result) {
        public InitialRows {
            result = PublicRecordSanitizer.sanitizePage(result);
        }
    }

    // The caller explicitly checks model.read before this internal call. Use the
    // same list path for record filtering, masking and public record sanitization.
    private InitialRows firstRows(PageSchemaDTO page, ListInitialization settings) {
        if (settings == null || settings.views() == null || settings.views().selected() != null
                || page.getDataSources() != null || page.getBlocks() == null
                || (page.getLinkageRules() != null && !page.getLinkageRules().isEmpty())
                || (page.getExtension() != null && page.getExtension().keySet().stream().anyMatch(k -> !"mobileUx".equals(k)))
                || com.auraboot.framework.application.security.MachineDataAccessContext.isActive()
                || com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()) return null;
        var model = page.getModelCode();
        var definition = metaModelService.getModelDefinition(model).orElse(null);
        if (definition == null || !model.equals(definition.getCode())
                || definition.getTableName() == null || !definition.getTableName().startsWith("mt_")
                || "view".equalsIgnoreCase(definition.getModelType())) return null;
        for (Object item : page.getBlocks()) {
            if (!(item instanceof Map<?,?> block) || !"table".equals(block.get("blockType"))) continue;
            if (!(block.get("columns") instanceof List<?> columns) || columns.isEmpty() || columns.size() > 128
                    || block.get("dataSource") != null || block.get("filters") != null
                    || !(block.get("defaultSort") instanceof Map<?,?> sort)
                    || !(sort.get("field") instanceof String field) || !field.matches("[a-zA-Z_][a-zA-Z0-9_]{0,127}")
                    || !(sort.get("order") instanceof String order) || !order.matches("(?i)asc|desc")) return null;
            var names = new LinkedHashSet<String>();
            for (var raw : columns) {
                if (!(raw instanceof Map<?,?> column)) return null;
                if (Boolean.TRUE.equals(column.get("isActionColumn"))) continue;
                if (!java.util.Set.of("field", "width", "label", "sortable", "dictCode", "renderType", "hidden")
                        .containsAll(column.keySet())) return null;
                if (column.get("renderType") != null && !"tag".equals(column.get("renderType"))
                        && !"text".equals(column.get("renderType"))) return null;
                if (!(column.get("field") instanceof String name) || !name.matches("[a-zA-Z_][a-zA-Z0-9_]{0,127}")
                        || name.equals("created_by") || name.equals("updated_by")) return null;
                names.add(name);
            }
            String fields = String.join(",", names);
            if (names.isEmpty() || fields.length() > 2048) return null;
            String direction = order.toLowerCase(java.util.Locale.ROOT);
            // Stay on the exact model that was authorized. Do not resolve a page alias again.
            var mode = DynamicQueryRequest.CountMode.onDemand;
            if (block.get("pagination") instanceof Map<?, ?> paging && paging.get("countMode") instanceof String value) {
                try { mode = DynamicQueryRequest.CountMode.valueOf(value); }
                catch (IllegalArgumentException invalid) { return null; }
            }
            var query = DynamicQueryRequest.builder().countMode(mode).pageNum(1).pageSize(20).listFields(fields)
                    .sortFields(parseSortFields(null, field, direction)).build();
            var result = dynamicDataService.list(model, query);
            return result == null ? null : new InitialRows(model, fields, field, direction, result);
        }
        return null;
    }

    @GetMapping("/{pageKey}/page-initial")
    @Parameter(name = "firstPage", in = io.swagger.v3.oas.annotations.enums.ParameterIn.QUERY,
            description = "Include eligible default desktop rows", schema = @io.swagger.v3.oas.annotations.media.Schema(type = "boolean"))
    @Operation(summary = "Read a published page and authorized list or form metadata in one snapshot")
    @RequirePermission(com.auraboot.framework.permission.constants.MetaPermission.PAGE_SCHEMA_READ)
    @org.springframework.transaction.annotation.Transactional(readOnly = true,
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ApiResponse<PageListInitialization> initializePageList(@PathVariable String pageKey,
            jakarta.servlet.http.HttpServletRequest request, jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        var page = runtimePages.project(pageKey, request);
        var model = page.getModelCode();
        var actor = MetaContext.getCurrentUserId();
        boolean form = "form".equalsIgnoreCase(page.getKind());
        boolean list = "list".equalsIgnoreCase(page.getKind());
        if ((!list && !form) || actor == null || !StringUtils.hasText(model)
                || !model.matches("[a-zA-Z0-9_]+") || !pageKey.equals(page.getPageKey())
                || !userPermissionService.hasPermission(actor, "model." + model + ".read")
                || (list && !userPermissionService.hasPermission(actor,
                    com.auraboot.framework.permission.constants.MetaPermission.VIEW_READ))) {
            return ApiResponse.success(new PageListInitialization(page, null, List.of(), null));
        }
        if (form) {
            // Only the model resolved from the published page can supply fields.
            // Forms never load saved views, pins, or list rows.
            var metadata = getListMetadata(model).getData();
            var settings = metadata == null ? null : new ListInitialization(metadata, null);
            return ApiResponse.success(new PageListInitialization(page, settings, List.of(), null));
        }
        var settings = loadListSettings(model, pageKey, true).getData();
        var requests = tableDictionaries(page);
        var dictionaries = requests.isEmpty() ? List.<com.auraboot.framework.meta.dto.DictDataResult>of()
                : dictService.batchLoadDictData(requests);
        String locale = locales.resolveLocale(request);
        dictionaries.forEach(entry -> com.auraboot.framework.meta.service.impl.DictLabelLocalizationHelper.localize(entry, locale));
        return ApiResponse.success(new PageListInitialization(page, settings, dictionaries,
                request != null && "true".equals(request.getParameter("firstPage")) ? firstRows(page, settings) : null));
    }

    static List<com.auraboot.framework.meta.dto.DictLoadRequest> tableDictionaries(PageSchemaDTO page) {
        Set<String> codes = new LinkedHashSet<>();
        if (page.getBlocks() == null) return List.of();
        for (Object raw : page.getBlocks()) {
            if (!(raw instanceof Map<?, ?> block) || !"table".equals(block.get("blockType"))) continue;
            var table = block.get("table") instanceof Map<?, ?> nested ? nested : block;
            if (!(table.get("columns") instanceof List<?> columns)) continue;
            for (Object column : columns) {
                if (column instanceof Map<?, ?> field && field.get("dictCode") instanceof String code
                        && !code.isBlank() && codes.size() < 64) codes.add(code);
            }
        }
        return codes.stream().map(code -> {
            var request = new com.auraboot.framework.meta.dto.DictLoadRequest();
            request.setCode(code);
            request.setVersionStrategy("latest");
            return request;
        }).toList();
    }

    @GetMapping("/{pageKey}/field-meta")
    @Operation(summary = "Get field metadata for rendering", description = "Returns field metadata including extension, dictCode, refTarget for page rendering")
    @RequirePermission("model.{pageKey}.read")
    public ApiResponse<List<com.auraboot.framework.meta.dto.MetaFieldDTO>> getFieldMeta(
            @Parameter(description = "Page key") @PathVariable String pageKey) {
        // Only schema aliases and schema-only fallbacks need this lookup. Memoize misses too.
        class SchemaLookup implements java.util.function.Supplier<PageSchemaDTO> {
            private Optional<PageSchemaDTO> page;
            public PageSchemaDTO get() {
                if (page == null) page = Optional.ofNullable(findPageSchemaQuietly(pageKey));
                return page.orElse(null);
            }
        }
        var schema = new SchemaLookup();
        var resolved = resolveModel(pageKey, schema);
        String modelCode = resolved.code();
        Long tenantId = MetaContext.exists() ? MetaContext.getCurrentTenantId() : null;
        if (applicationRuntimePrimaryEnabled && tenantId != null
                && defaultApplicationCode != null && !defaultApplicationCode.isBlank()) {
            var releaseFields = applicationRuntimeDefinitionCatalog.findFieldMetadata(tenantId, defaultApplicationCode.trim(), modelCode);
            if (releaseFields.isPresent()) {
                List<com.auraboot.framework.meta.dto.MetaFieldDTO> fields = releaseFields.get();
                enrichDictOptions(fields);
                return ApiResponse.success(fields);
            }
        }
        // Reuse the PID, not the fields: getModelFields checks the current metadata revision.
        String pid = applicationRuntimePrimaryEnabled ? null
                : resolved.direct().map(ModelDefinition::getBindingModelPid).orElse(null);
        if (!StringUtils.hasText(pid)) {
            var model = metaModelService.findByCode(modelCode);
            if (model == null) {
                if (isSchemaOnlyPage(schema.get())) return ApiResponse.success(Collections.emptyList());
                return ApiResponse.error("Model not found: " + modelCode);
            }
            pid = model.getPid();
        }
        var fields = modelFieldBindingService.getModelFields(pid);
        enrichDictOptions(fields);
        return ApiResponse.success(fields);
    }

    /**
     * Resolve a dict code into mobile-consumable options. Primary source is
     * the enabled dict-item table (items live outside the dict row); falls
     * back to the inline bean payload when the dict row carries one.
     */
    private List<Map<String, Object>> resolveDictItems(String dictCode) {
        DictDTO dict = dictService.findByCode(dictCode);
        if (dict == null) {
            return List.of();
        }
        List<Map<String, Object>> options = new ArrayList<>();
        List<DictItem> items = dict.getId() != null
                ? dictService.findEnabledItems(dict.getId()) : null;
        if (items != null) {
            for (DictItem item : items) {
                String value = item.getValue();
                if (value == null) {
                    continue;
                }
                Map<String, Object> option = new LinkedHashMap<>();
                option.put("value", value);
                option.put("label", item.getLabel() != null ? item.getLabel() : value);
                if (item.getSortNo() != null) {
                    option.put("sortNo", item.getSortNo());
                }
                options.add(option);
            }
            return options;
        }
        if (dict.getItems() == null) {
            return options;
        }
        for (com.auraboot.framework.meta.entity.payload.DataSourceItemBean item : dict.getItems()) {
            Object value = item.getValue() != null ? item.getValue() : item.getCode();
            if (value == null) {
                continue;
            }
            Map<String, Object> option = new LinkedHashMap<>();
            option.put("value", String.valueOf(value));
            option.put("label", item.getLabel() != null ? item.getLabel() : String.valueOf(value));
            if (item.getOrder() != null) {
                option.put("sortNo", item.getOrder());
            }
            options.add(option);
        }
        return options;
    }

    /**
     * Inline static-dict options for fields bound via dictCode so rendering
     * clients (mobile offline forms) get selectable options without a second
     * dict round-trip. Fields that already carry options are left untouched;
     * resolution failures degrade silently to dictCode-only metadata.
     */
    private void enrichDictOptions(List<com.auraboot.framework.meta.dto.MetaFieldDTO> fields) {
        if (fields == null || fields.isEmpty()) {
            return;
        }
        var byDictionary = fields.stream()
                .filter(field -> field.getOptions() == null && field.getDictCode() != null && !field.getDictCode().isBlank())
                .collect(java.util.stream.Collectors.groupingBy(
                        com.auraboot.framework.meta.dto.MetaFieldDTO::getDictCode,
                        LinkedHashMap::new, java.util.stream.Collectors.toList()));
        for (var group : byDictionary.entrySet()) {
            String dictCode = group.getKey();
            try {
                var options = resolveDictItems(dictCode);
                if (!options.isEmpty()) {
                    group.getValue().forEach(field -> field.setOptions(options));
                }
            } catch (Exception e) {
                log.debug("Dict option resolution failed for {}: {}", logSafe(dictCode), logSafe(e.getMessage()));
            }
        }
    }

    private PageSchemaDTO findPageSchemaQuietly(String pageKey) {
        try {
            return pageSchemaService.findByPageKey(pageKey);
        } catch (Exception e) {
            log.debug("No page schema found for pageKey={}: {}", logSafe(pageKey), logSafe(e.getMessage()));
            return null;
        }
    }

    private String findListModelCodeQuietly(String pageKey) {
        try {
            return pageSchemaService.findListModelCode(pageKey);
        } catch (Exception e) {
            log.debug("No list mapping for pageKey={}: {}", logSafe(pageKey), logSafe(e.getMessage()));
            return null;
        }
    }

    private boolean isSchemaOnlyPage(PageSchemaDTO pageSchema) {
        if (pageSchema == null || pageSchema.getExtension() == null) {
            return false;
        }
        Map<String, Object> extension = pageSchema.getExtension();
        if (Boolean.TRUE.equals(extension.get("skipFieldMeta"))
                || Boolean.TRUE.equals(extension.get("customOnly"))) {
            return true;
        }
        Object dataSource = extension.get("dataSource");
        if (dataSource instanceof Map<?, ?> dataSourceMap) {
            Object type = dataSourceMap.get("type");
            return type != null && "api".equalsIgnoreCase(String.valueOf(type));
        }
        return false;
    }

    private PageMetaResponse schemaOnlyMeta(String pageKey, PageSchemaDTO pageSchema, String modelCode) {
        return PageMetaResponse.builder()
                .pageKey(pageKey)
                .modelCode(modelCode)
                .title(schemaTitle(pageSchema, modelCode))
                .fields(Collections.emptyList())
                .schema(schemaJson(pageSchema))
                .permissions(resolvePermissions(pageKey, null))
                .availableViews(pageSchema == null ? List.of("table") : deriveAvailableViews(pageSchema))
                .build();
    }

    private Map<String, Object> schemaJson(PageSchemaDTO pageSchema) {
        if (pageSchema == null) {
            return null;
        }
        Map<String, Object> schemaJson = new LinkedHashMap<>();
        if (pageSchema.getBlocks() != null) schemaJson.put("blocks", pageSchema.getBlocks());
        if (pageSchema.getLayout() != null) schemaJson.put("layout", pageSchema.getLayout());
        if (pageSchema.getTitle() != null) schemaJson.put("title", pageSchema.getTitle());
        if (pageSchema.getExtension() != null) schemaJson.put("extension", pageSchema.getExtension());
        return schemaJson;
    }

    private String schemaTitle(PageSchemaDTO pageSchema, String fallback) {
        if (pageSchema == null) {
            return fallback;
        }
        Map<String, Object> title = pageSchema.getTitle();
        if (title != null && !title.isEmpty()) {
            Object zh = title.get("zh-CN");
            if (zh != null && !String.valueOf(zh).isBlank()) {
                return String.valueOf(zh);
            }
            Object en = title.get("en-US");
            if (en != null && !String.valueOf(en).isBlank()) {
                return String.valueOf(en);
            }
            Object first = title.values().iterator().next();
            if (first != null && !String.valueOf(first).isBlank()) {
                return String.valueOf(first);
            }
        }
        return pageSchema.getName() != null && !pageSchema.getName().isBlank()
                ? pageSchema.getName()
                : fallback;
    }

    /**
     * 联合保存主表和子表数据
     *
     * 在单个事务中保存主表记录及其关联的子表记录。
     * 支持创建和更新操作（根据主表数据是否包含ID自动判断）。
     *
     * 请求格式示例:
     * {
     *   "masterData": { "customer_name": "张三", "total_amount": 1000 },
     *   "tables": {
     *     "items": [
     *       { "product_id": "P1", "quantity": 2, "unit_price": 100 },
     *       { "product_id": "P2", "quantity": 3, "unit_price": 200 }
     *     ],
     *     "payments": [
     *       { "payment_method": "credit_card", "amount": 500 }
     *     ]
     *   },
     *   "replaceExisting": true
     * }
     */
    @PostMapping("/{pageKey}/joint-save")
    @Operation(summary = "联合保存主表和子表", description = "在单个事务中保存主表及其关联的子表数据")
    @RequirePermission("model.{pageKey}.update")
    @com.auraboot.framework.permission.annotation.DomainAuthorizationDelegated
    public ApiResponse<JointSubTableSaveResponse> saveWithRelations(
            @Parameter(description = "页面Key") @PathVariable String pageKey,
            @RequestBody JointSubTableSaveRequest request) {
        log.info("联合保存数据: pageKey={}, tables={}", logSafe(pageKey),
                logSafe(request.getTables() != null ? request.getTables().keySet() : "null"));

        String modelCode = resolveModelCode(pageKey);
        JointSubTableSaveResponse result = dynamicDataService.saveWithRelations(modelCode, request);
        return ApiResponse.success(result);
    }

}

package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.AnalysisBinding;
import com.auraboot.framework.bi.service.ReportAggregateQueryService;
import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.auraboot.framework.permission.service.FieldPermissionService;
import com.auraboot.framework.semantic.mapper.AbSemanticMetricMapper;
import com.auraboot.framework.semantic.mapper.AbSemanticModelMapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.*;
import java.util.function.Consumer;
import java.util.function.IntFunction;

@Service
@RequiredArgsConstructor
public class DatasetReader {
    private final org.springframework.beans.factory.ObjectProvider<
                    com.auraboot.framework.bi.report.runtime.SharedDatasets>
            shared;
    private final NamedQueryService named;

    ScaledGroup.Output grouped(JsonNode doc, JsonNode step, boolean preview, Integer through) {
        return ScaledGroup.execute(named, doc, step, preview, through);
    }

    private final ReportBatchCatalog catalogBatches;
    private final MetaModelService models;
    private final DynamicDataService dynamic;
    private final PermissionEvaluator permissions;
    private final FieldPermissionService fieldPermissions;
    private final ReportAggregateQueryService aggregates;
    private final AbSemanticModelMapper semanticModels;
    private final AbSemanticMetricMapper semanticMetrics;
    private final com.auraboot.framework.semantic.parser.SemanticYamlParser yaml;
    private final ObjectMapper json;
    static final int GROUP_CAP = 1000;
    static final int PAGE = 500;
    static final int ROW_CAP = 50000;

    record Read(String strategy, long scanned, String resource) {}

    /** A chart can reference an authorized dataset that has no sheet or relation. */
    Read project(
            JsonNode ds,
            Map<String, Object> params,
            ReportBatchCatalog.Batch batch,
            int budget,
            Consumer<Map<String, Object>> sink) {
        check(!"semantic".equals(ds.at("/source/kind").asText()), "NO_DETAIL_FALLBACK");
        return read(ds, List.of(), params, null, batch, budget, sink);
    }

    Read read(
            JsonNode ds,
            List<JsonNode> measures,
            Map<String, Object> params,
            DatasetReducer reducer,
            ReportBatchCatalog.Batch batch,
            int budget,
            Consumer<Map<String, Object>> sink) {
        return read(ds, measures, params, reducer, null, batch, budget, sink);
    }

    Read read(
            JsonNode ds,
            List<JsonNode> measures,
            Map<String, Object> params,
            DatasetReducer reducer,
            SemanticLevels projections,
            ReportBatchCatalog.Batch batch,
            int budget,
            Consumer<Map<String, Object>> sink) {
        return read(ds, measures, params, reducer, projections, batch, budget, sink, null);
    }

    // Capture identities only for the bounded, authorized explanation. Never put them
    // into a projection, a prepared row, a materialization or a report export.
    public List<Map<String, Object>> traceInput(
            JsonNode ds, Map<Map<String, Object>, String> identities) {
        check("model".equals(ds.at("/source/kind").asText()), "NO_RECORD_SOURCE");
        var rows = new ArrayList<Map<String, Object>>();
        read(ds, List.of(), Map.of(), null, null, null, 128, rows::add, identities);
        return rows;
    }

    List<Map<String, Object>> documentRows(JsonNode ds, Map<String, Object> params,
            Map<Map<String, Object>, String> identities, int budget) {
        var rows = new ArrayList<Map<String, Object>>();
        read(ds, List.of(), params, null, null, null, budget, rows::add, identities);
        return rows;
    }

    // Keep non-additive SharedRow parts intact when replaying a contribution.
    public static BigDecimal traceMeasure(List<Map<String, Object>> rows, String field, String op) {
        var measure =
                com.fasterxml.jackson.databind.node.JsonNodeFactory.instance
                        .objectNode()
                        .put("id", "trace")
                        .put("kind", "countRows".equals(op) ? "countRows" : "aggregate")
                        .put("field", field)
                        .put("op", op);
        var bucket = new DatasetReducer.Bucket(List.of(measure));
        rows.forEach(bucket::add);
        return bucket.finish().get("trace");
    }

    public static java.util.function.Predicate<Map<String, Object>> traceFilter(JsonNode ds) {
        var tests = filters(ds, Map.of());
        return row -> tests.stream().allMatch(f -> f.accepts(row));
    }

    private Read read(
            JsonNode ds,
            List<JsonNode> measures,
            Map<String, Object> params,
            DatasetReducer reducer,
            SemanticLevels projections,
            ReportBatchCatalog.Batch batch,
            int budget,
            Consumer<Map<String, Object>> sink,
            Map<Map<String, Object>, String> identities) {
        boolean detail = reducer == null || reducer.detail(ds.path("id").asText());
        var source = ds.path("source");
        var grain = names(ds.path("grain"), null);
        var fields = names(ds.path("fields"), "id");
        var conditions = filters(ds, params);
        check(!grain.isEmpty() && fields.size() <= 128, "DATASET_SHAPE");
        var proof = batch == null ? null : catalogBatches.proof();
        Consumer<Map<String, Object>> projected =
                raw -> {
                    Map<String, Object> row = SharedRow.projection(raw);
                    for (var f : ds.path("fields")) {
                        String id = f.path("id").asText();
                        check(raw.containsKey(id), "FIELD_UNAVAILABLE");
                        Object v = raw.get(id);
                        check(v != null || f.path("nullable").asBoolean(), "NULL_FIELD");
                        row.put(id, typed(v, f.path("type").asText()));
                    }
                    if (proof != null) proof.accept(row);
                    if (conditions.stream().allMatch(c -> c.accepts(row))) {
                        if (identities != null) {
                            check(
                                    raw.get("pid") instanceof String pid && !pid.isBlank(),
                                    "TRACE_IDENTITY");
                            identities.put(row, (String) raw.get("pid"));
                        }
                        sink.accept(row);
                    }
                };
        String kind = source.path("kind").asText();
        if ("semantic".equals(kind)) {
            check(reducer != null, "NO_DETAIL_FALLBACK");
            return semantic(ds, measures, grain, conditions, budget, sink, reducer, projections);
        }
        check(measures.stream().noneMatch(m -> m.has("metricCode")), "NO_DETAIL_FALLBACK");
        if ("analysis".equals(kind)) {
            check(batch == null, "SNAPSHOT_DOMAIN");
            var spec = source.path("query");
            var columns = AnalysisBinding.columns(spec, "/source/query");
            var query = json.convertValue(spec, AggregateQueryRequest.class);
            var rows = aggregates.execute(query).getRows();
            check(rows.size() <= budget && rows.size() <= query.getLimit(), "ANALYSIS_LIMIT");
            int ordinal = 0;
            for (var row : rows) {
                var values = new LinkedHashMap<String, Object>();
                values.put("position", ++ordinal);
                for (int i = 0; i < columns.size(); i++) {
                    String column = columns.get(i);
                    check(row.containsKey(column), "ANALYSIS_COLUMN");
                    values.put("value" + (i + 1), row.get(column));
                }
                projected.accept(values);
            }
            return new Read(
                    "BI_AGGREGATE",
                    rows.size(),
                    spec.path("semanticModelCode").asText(query.getModelCode()));
        }
        if ("shared".equals(kind)) {
            check(batch == null, "SNAPSHOT_DOMAIN");
            var rows = shared.getObject().read(ds, budget);
            rows.forEach(projected);
            return new Read(
                    "SHARED",
                    rows.size(),
                    source.path("code").asText() + "@" + source.path("version").asInt());
        }
        if ("model".equals(kind)) {
            String model = source.path("modelCode").asText();
            if (!permissions.canAction(MetaContext.getCurrentMemberId(), model, "read"))
                throw new AccessDeniedException("Model read denied");
            var metadata = models.findByCodeOrThrow(model);
            check(
                    metadata.getSourceType() == null
                            || "physical".equalsIgnoreCase(metadata.getSourceType()),
                    "SNAPSHOT_DOMAIN");
            var definitions = models.getModelFields(model);
            var available = definitions.stream().map(f -> f.getCode()).toList();
            check(available.containsAll(fields), "MODEL_FIELD");
            var access =
                    fieldPermissions.getFieldPermissions(MetaContext.getCurrentMemberId(), model);
            if (access == null
                    || access.hiddenFields() == null
                    || !Collections.disjoint(fields, access.hiddenFields()))
                throw new AccessDeniedException("Model field read denied");
            // The physical mapper may omit SQL NULL keys. Only restore authorized optional
            // model columns. The DSL nullability check still runs during projection.
            var optional =
                    definitions.stream()
                            .filter(f -> fields.contains(f.getCode()) && !f.isRequired())
                            .map(f -> f.getCode())
                            .toList();
            var order = grain.stream().map(k -> SortField.builder().fieldName(k).build()).toList();
            var where = modelConditions(conditions);
            long count =
                    pages(
                            page ->
                                    dynamic.list(
                                            model,
                                            DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                                                    .pageNum(page)
                                                    .pageSize(PAGE)
                                                    .sortFields(order)
                                                    .conditions(where)
                                                    .build()),
                            budget,
                            raw -> {
                                if (raw.keySet().containsAll(fields)
                                        || com.auraboot.framework.application.security
                                                .MachineDataAccessContext.isActive()) {
                                    projected.accept(raw);
                                } else {
                                    var row = new LinkedHashMap<>(raw);
                                    optional.forEach(k -> row.putIfAbsent(k, null));
                                    projected.accept(row);
                                }
                            });
            return new Read("MODEL_PAGE", count, String.valueOf(metadata.getVersion()));
        }
        check(
                "namedQuery".equals(kind) || ("dataset".equals(kind) && batch != null),
                "SNAPSHOT_DOMAIN");
        String code = source.path(batch == null ? "queryCode" : "code").asText();
        var def = definition(code);
        var catalog = def.definition();
        var args = arguments(source, params);
        var request = new NamedQueryTestRequest();
        request.setExpectedDefinitionFingerprint(def.fingerprint());
        request.setPublishedOutputFields(Set.copyOf(fields));
        request.setParameters(args);
        request.setExecuteQuery(true);
        var sums =
                measures.stream()
                        .filter(m -> "sum".equals(m.path("op").asText()))
                        .map(m -> m.path("field").asText())
                        .distinct()
                        .toList();
        boolean push =
                batch == null
                        && !detail
                        && !sums.isEmpty()
                        && measures.stream().noneMatch(m -> m.has("groupMatch"))
                        && sums.size() == measures.size()
                        && Collections.disjoint(grain, sums)
                        && grain.size() + sums.size() == fields.size()
                        && fields.containsAll(sums)
                        && conditions.stream().allMatch(f -> grain.contains(f.field()));
        if (push) request.setReportRollup(new NamedQueryRollup(grain, sums));
        else {
            var order = com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.arrayNode();
            for (String key : grain) order.addObject().put("field", key).put("direction", "asc");
            request.setOrderConditions(order);
        }
        request.setSize(PAGE);
        var sortable =
                catalog.getFields().stream()
                        .filter(f -> Boolean.TRUE.equals(f.getSortable()))
                        .map(f -> f.getFieldCode())
                        .toList();
        long count =
                pages(
                        page -> {
                            if (page > 1)
                                check(push || sortable.containsAll(grain), "UNSTABLE_PAGE");
                            request.setPage(page);
                            return named.executeQuery(code, request);
                        },
                        Math.min(push ? GROUP_CAP : ROW_CAP, budget),
                        projected);
        if (batch != null) {
            proof.finish(batch.partitions().get(code), catalog);
            return new Read("SEALED_BATCH", count, batch.version());
        }
        return new Read(push ? "SOURCE_GROUP" : "NAMED_PAGE", count, def.fingerprint());
    }

    private NamedQueryService.ExecutionDefinition definition(String code) {
        var def = named.describeExecution(code);
        var catalog = def.definition();
        check("published".equalsIgnoreCase(catalog.getStatus()), "QUERY_NOT_PUBLISHED");
        check(
                catalog.getActionCode() != null && !catalog.getActionCode().isBlank(),
                "ACTION_REQUIRED");
        check(
                catalog.getConnectorPid() == null || catalog.getConnectorPid().isBlank(),
                "SNAPSHOT_DOMAIN");
        check(
                catalog.getResourceCode() != null && !catalog.getResourceCode().isBlank(),
                "RESOURCE_REQUIRED");
        return def;
    }

    // Reuse the model service so record scopes and field masks are applied on every action.
    @org.springframework.transaction.annotation.Transactional(
            propagation = org.springframework.transaction.annotation.Propagation.REQUIRES_NEW,
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public List<Map<String, Object>> actionRows(
            JsonNode ds, JsonNode base, int page, String targetPid) {
        String model = base.at("/source/modelCode").asText();
        if (!permissions.canAction(MetaContext.getCurrentMemberId(), model, "read"))
            throw new AccessDeniedException("Model read denied");
        var metadata = models.findByCodeOrThrow(model);
        check(
                metadata.getSourceType() == null
                        || "physical".equalsIgnoreCase(metadata.getSourceType()),
                "SNAPSHOT_DOMAIN");
        var names = new LinkedHashSet<String>();
        base.path("fields").forEach(f -> names.add(f.path("id").asText()));
        var definitions = models.getModelFields(model);
        var available = definitions.stream().map(f -> f.getCode()).toList();
        check(!names.isEmpty() && available.containsAll(names), "MODEL_FIELD");
        var access = fieldPermissions.getFieldPermissions(MetaContext.getCurrentMemberId(), model);
        if (access == null
                || access.hiddenFields() == null
                || !Collections.disjoint(names, access.hiddenFields()))
            throw new AccessDeniedException("Model field read denied");
        var where = new ArrayList<>(filters(ds, Map.of()));
        if (base != ds) where.addAll(filters(base, Map.of()));
        check(where.stream().allMatch(f -> names.contains(f.field())), "FILTER_BINDING");
        var conditions = new ArrayList<>(modelConditions(where));
        if (targetPid != null)
            conditions.add(
                    QueryCondition.builder()
                            .fieldName("pid")
                            .operator(QueryCondition.Operator.EQ)
                            .value(targetPid)
                            .build());
        var result =
                dynamic.list(
                        model,
                        DynamicQueryRequest.builder()
                                .pageNum(page)
                                .pageSize(20)
                                .conditions(conditions)
                                .build());
        var out = new ArrayList<Map<String, Object>>();
        for (var row : result.getRecords()) {
            if (!(row.get("pid") instanceof String pid) || pid.isBlank()) continue;
            Map<String, Object> record = new LinkedHashMap<>();
            record.put("pid", pid);
            for (String name : names)
                if (row.containsKey(name) && !name.equals("pid")) record.put(name, row.get(name));
            out.add(record);
        }
        return out;
    }

    private static List<QueryCondition> modelConditions(List<DatasetValues.Predicate> conditions) {
        return conditions.stream()
                .map(
                        c ->
                                QueryCondition.builder()
                                        .fieldName(c.field())
                                        .operator(QueryCondition.Operator.fromCode(c.op()))
                                        .values(
                                                c.expected() instanceof List<?> list
                                                        ? new ArrayList<>(list)
                                                        : null)
                                        .value(c.expected())
                                        .build())
                .toList();
    }

    DatasetEngine.Options options(
            JsonNode ds,
            Map<String, Object> params,
            JsonNode spec,
            DatasetEngine.Lookup query,
            String search,
            List<String> parents,
            int budget) {
        var source = ds.path("source");
        if (!Set.of("model", "namedQuery").contains(source.path("kind").asText())
                || budget < OptionPage.SIZE + 1
                || names(ds.path("fields"), "id").size() > 128
                || ds.path("grain").isEmpty()) return null;
        var cursor = query.after();
        if (cursor != null
                && (cursor.label().chars().anyMatch(c -> Character.isSurrogate((char) c))
                        || cursor.value().chars().anyMatch(c -> Character.isSurrogate((char) c))))
            return null;
        var clauses = new ArrayList<NamedQueryOptions.Filter>();
        var referenced = new HashSet<String>();
        String key = spec.path("valueField").asText(),
                label = spec.path("labelField").asText(),
                parent = spec.path("parentField").asText("");
        referenced.add(key);
        referenced.add(label);
        if (!parent.isEmpty()) referenced.add(parent);
        if (spec.has("filterField")) {
            String field = spec.get("filterField").asText();
            referenced.add(field);
            clauses.add(new NamedQueryOptions.Filter(field, parents, false));
        }
        for (var condition : filters(ds, params)) {
            if (!Set.of("eq", "ne", "in").contains(condition.op())) return null;
            referenced.add(condition.field());
            var value = condition.expected();
            var items = value instanceof List<?> list ? list : List.of(value);
            clauses.add(
                    new NamedQueryOptions.Filter(
                            condition.field(),
                            items.stream().map(Object::toString).toList(),
                            condition.op().equals("ne")));
        }
        var required = new HashSet<String>();
        var fields = new HashSet<String>();
        for (var field : ds.path("fields")) {
            String name = field.path("id").asText();
            if (!field.path("nullable").asBoolean()) required.add(name);
            if (referenced.contains(name) && !"string".equals(field.path("type").asText()))
                return null;
            fields.add(name);
        }
        var options =
                new NamedQueryOptions(
                        key,
                        label,
                        parent,
                        clauses,
                        required,
                        search,
                        cursor == null ? null : cursor.label(),
                        cursor == null ? null : cursor.value(),
                        cursor == null ? query.page() * OptionPage.SIZE : 0,
                        OptionPage.SIZE + 1);
        if ("model".equals(source.path("kind").asText()))
            return modelOptions(ds, params, query, options, fields, referenced);
        String code = source.path("queryCode").asText();
        var definition = definition(code);
        for (var field : definition.definition().getFields()) {
            if (referenced.contains(field.getFieldCode())
                    && !Set.of("string", "text", "varchar")
                            .contains(
                                    Objects.toString(field.getDataType(), "")
                                            .toLowerCase(Locale.ROOT))) return null;
        }
        var request = new NamedQueryTestRequest();
        request.setExpectedDefinitionFingerprint(definition.fingerprint());
        request.setPublishedOutputFields(Set.copyOf(fields));
        request.setParameters(arguments(source, params));
        request.setExecuteQuery(true);
        request.setPage(1);
        request.setSize(OptionPage.SIZE + 1);
        request.setReportOptions(options);
        var page = named.executeQuery(code, request);
        if (request.getReportOptions() == null)
            return projectedOptions(ds, params, options, query, Set.of());
        var rows = page.getRecords();
        check(
                rows != null && !rows.isEmpty() && rows.size() <= OptionPage.SIZE + 1,
                "INCOMPLETE_PAGE");
        var first = rows.get(0);
        if (!Boolean.FALSE.equals(first.get("ab_fallback"))) return null;
        check(Boolean.FALSE.equals(first.get("ab_ambiguous")), "LOOKUP_AMBIGUOUS");
        var choices = new OptionPage(0, null, true);
        for (var row : rows)
            if (row.get("ab_value") != null)
                choices.accept(
                        new DatasetEngine.Choice(
                                row.get("ab_value").toString(),
                                row.get("ab_label").toString(),
                                Objects.toString(row.get("ab_parent"), null)));
        return choices.result();
    }

    private DatasetEngine.Options modelOptions(
            JsonNode ds,
            Map<String, Object> params,
            DatasetEngine.Lookup query,
            NamedQueryOptions options,
            Set<String> fields,
            Set<String> referenced) {
        var source = ds.path("source");
        String key = options.key(),
                label = options.label(),
                parent = options.parent(),
                search = options.search();
        var required = options.required();
        String model = source.path("modelCode").asText();
        if (!permissions.canAction(MetaContext.getCurrentMemberId(), model, "read"))
            throw new AccessDeniedException("Model read denied");
        var meta = models.findByCodeOrThrow(model);
        if (meta.getSourceType() != null && !"physical".equalsIgnoreCase(meta.getSourceType()))
            return null;
        for (var field : models.getModelFields(model)) {
            if (referenced.contains(field.getCode())
                    && !Set.of("string", "text", "varchar")
                            .contains(
                                    Objects.toString(field.getDataType(), "")
                                            .toLowerCase(Locale.ROOT))) return null;
        }
        var window = new PhysicalWindow(options, fields);
        var result =
                dynamic.list(
                        model,
                        DynamicQueryRequest.builder()
                                .pageNum(1)
                                .pageSize(21)
                                .conditions(modelConditions(filters(ds, params)))
                                .physicalWindow(window)
                                .build());
        if (!window.applied()) return projectedOptions(ds, params, options, query, window.masked());
        var choices = new OptionPage(0, null, false);
        for (var row : result.getRecords()) {
            check(row.keySet().containsAll(fields), "FIELD_UNAVAILABLE");
            for (String name : required) check(row.get(name) != null, "NULL_FIELD");
            var value = Objects.toString(row.get(key), "").trim();
            var title = Objects.toString(row.get(label), "").trim();
            if (value.isEmpty()
                    || title.isEmpty()
                    || !(title + " " + value).toLowerCase(Locale.ROOT).contains(search))
                return null;
            choices.accept(
                    new DatasetEngine.Choice(
                            value,
                            title,
                            parent.isEmpty() ? null : Objects.toString(row.get(parent), null)));
        }
        return choices.result();
    }

    // An authorized projection can change equality and order. Never search raw masked
    // columns. Bound source pages independently of the retained option window.
    private DatasetEngine.Options projectedOptions(
            JsonNode ds,
            Map<String, Object> params,
            NamedQueryOptions options,
            DatasetEngine.Lookup query,
            Set<String> masked) {
        var input = (com.fasterxml.jackson.databind.node.ObjectNode) ds.deepCopy();
        var filters = input.putArray("filters");
        for (var filter : ds.path("filters"))
            if (!masked.contains(filter.path("field").asText())) filters.add(filter);
        var page =
                new OptionPage(
                        query.page(),
                        query.after(),
                        options.key().equals(options.label()) && options.parent().isEmpty());
        var scanLimit = Math.min(ROW_CAP, 1000000 / Math.max(1, ds.path("fields").size()));
        project(
                input,
                params,
                null,
                scanLimit,
                row -> {
                    for (var clause : options.filters()) {
                        var value = row.get(clause.field());
                        if (value == null
                                || clause.values().contains(value.toString()) == clause.exclude())
                            return;
                    }
                    var key = Objects.toString(row.get(options.key()), "").trim();
                    var label = Objects.toString(row.get(options.label()), "").trim();
                    if (key.isEmpty()
                            || label.isEmpty()
                            || key.length() > 512
                            || label.length() > 512
                            || !(label + " " + key)
                                    .toLowerCase(Locale.ROOT)
                                    .contains(options.search())) return;
                    page.accept(
                            new DatasetEngine.Choice(
                                    key,
                                    label,
                                    options.parent().isEmpty()
                                            ? null
                                            : Objects.toString(row.get(options.parent()), null)));
                });
        return page.result();
    }

    static Map<String, Object> arguments(JsonNode source, Map<String, Object> params) {
        Map<String, Object> args = new LinkedHashMap<>();
        for (var a : source.path("args")) {
            var value = resolve(a.path("value"), params);
            String key = a.path("name").asText();
            check(
                    value != null
                            && !Set.of("tenantId", "currentUserId", "currentUserPid").contains(key),
                    "QUERY_ARGUMENT");
            if (value instanceof Map<?, ?> range) {
                for (String end : List.of("start", "end"))
                    check(
                            args.putIfAbsent(key + "_" + end, range.get(end)) == null,
                            "QUERY_ARGUMENT");
            } else check(args.putIfAbsent(key, value) == null, "QUERY_ARGUMENT");
        }
        return args;
    }

    static long pages(
            IntFunction<PaginationResult<Map<String, Object>>> fetch,
            int budget,
            Consumer<Map<String, Object>> sink) {
        long total = -1, seen = 0;
        int size = -1;
        for (int page = 1; page <= 100; page++) {
            var batch = fetch.apply(page);
            check(
                    batch != null
                            && batch.getRecords() != null
                            && batch.getTotal() != null
                            && batch.getPageSize() != null
                            && batch.getPageSize() > 0
                            && Objects.equals(batch.getPage(), page),
                    "INCOMPLETE_PAGE");
            if (page == 1) {
                total = batch.getTotal();
                size = batch.getPageSize();
                check(total >= 0 && total <= budget && size <= PAGE, "RESULT_LIMIT");
            }
            check(
                    batch.getTotal() == total
                            && batch.getPageSize() == size
                            && batch.getRecords().size() == Math.min(size, total - seen),
                    "INCOMPLETE_PAGE");
            batch.getRecords().forEach(sink);
            seen += batch.getRecords().size();
            if (seen == total) return seen;
        }
        throw new com.auraboot.framework.exception.BusinessException(
                com.auraboot.framework.common.constant.ResponseCode.BadParam, "PAGE_LIMIT");
    }

    static List<AggregateQueryRequest.FilterConfig> semanticFilters(
            List<String> grain, List<Predicate> filters) {
        return filters.stream()
                .map(
                        c -> {
                            check(grain.contains(c.field()), "SEMANTIC_FILTER");
                            var f = new AggregateQueryRequest.FilterConfig();
                            f.setField(c.field());
                            f.setOperator(
                                    switch (c.op()) {
                                        case "le" -> "lte";
                                        case "ge" -> "gte";
                                        default -> c.op();
                                    });
                            f.setValue(c.expected());
                            return f;
                        })
                .toList();
    }

    private Read semantic(
            JsonNode ds,
            List<JsonNode> measures,
            List<String> grain,
            List<Predicate> filters,
            int budget,
            Consumer<Map<String, Object>> sink,
            DatasetReducer reducer,
            SemanticLevels projections) {
        var source = ds.path("source");
        var types = new HashMap<String, String>();
        ds.path("fields").forEach(f -> types.put(f.path("id").asText(), f.path("type").asText()));
        check(types.keySet().containsAll(grain), "SEMANTIC_DIMENSION");
        Long tenant = MetaContext.getCurrentTenantId();
        String code = source.path("modelCode").asText();
        var q = new AggregateQueryRequest();
        q.setSemanticModelCode(code);
        q.setDimensions(grain);
        q.setLimit(GROUP_CAP);
        aggregates.validateAccess(q);
        var found =
                semanticModels.listActiveByTenant(tenant).stream()
                        .filter(m -> code.equals(m.getCode()))
                        .toList();
        check(
                found.size() == 1
                        && source.path("version").asText().equals(found.getFirst().getVersion()),
                "MODEL_REVISION");
        var model = found.getFirst();
        var active = semanticMetrics.listActiveByModel(tenant, model.getPid());
        check(!measures.isEmpty(), "METRIC_REQUIRED");
        var definition = yaml.parse(model.getYamlSource());
        boolean needsLevels = false;
        var additive = new HashSet<String>();
        for (var m : definition.getMeasures()) {
            if ("sum".equalsIgnoreCase(m.getAgg()) || "count".equalsIgnoreCase(m.getAgg()))
                additive.add(m.getCode());
        }
        var requested = new ArrayList<MetricConfig>();
        for (var measure : measures) {
            String key = measure.path("metricCode").asText();
            String version = measure.path("version").asText();
            var published =
                    active.stream()
                            .filter(m -> key.equals(m.getCode()) && version.equals(m.getVersion()))
                            .toList();
            check(measure.has("metricCode") && published.size() == 1, "METRIC_REVISION");
            String kind = published.getFirst().getMetricType();
            check("simple".equalsIgnoreCase(kind) || "ratio".equalsIgnoreCase(kind), "METRIC_KIND");
            boolean sum =
                    definition.getMetrics().stream()
                            .anyMatch(
                                    m ->
                                            key.equals(m.getCode())
                                                    && m.getTypeParams() != null
                                                    && additive.contains(
                                                            m.getTypeParams().get("measure")));
            needsLevels |= !sum || !"simple".equalsIgnoreCase(kind);
            var metric = new MetricConfig();
            metric.setField(key);
            metric.setAlias(key);

            requested.add(metric);
        }
        q.setMetrics(requested);
        q.setFilters(semanticFilters(grain, filters));
        var rows = aggregates.execute(q).getRows();
        check(rows.size() < GROUP_CAP && rows.size() <= budget, "INCOMPLETE_AGGREGATE");
        for (var raw : rows) {
            var row = new SharedRow();
            row.requiresExactLevel = needsLevels;
            for (var key : grain) {
                check(raw.containsKey(key), "SEMANTIC_DIMENSION");
                row.put(key, typed(raw.get(key), types.get(key)));
            }
            row.putAll(metricValues(raw, measures));
            sink.accept(row);
        }
        int scanned = rows.size();
        if (projections != null) {
            for (var fields : projections.requested()) {
                check(grain.containsAll(fields), "METRIC_GRAIN");
                q.setDimensions(fields);
                var groups = aggregates.execute(q).getRows();
                scanned += groups.size();
                check(groups.size() < GROUP_CAP && scanned <= budget, "INCOMPLETE_AGGREGATE");
                var values = new LinkedHashMap<List<Object>, Map<String, BigDecimal>>();
                for (var row : groups) {
                    check(row.keySet().containsAll(fields), "SEMANTIC_DIMENSION");
                    var tuple = fields.stream().map(k -> typed(row.get(k), types.get(k))).toList();
                    check(
                            values.putIfAbsent(tuple, metricValues(row, measures)) == null,
                            "METRIC_GROUP");
                }
                projections.bind(fields, values);
            }
        }
        if (needsLevels) {
            String id = ds.path("id").asText();
            var keys = reducer.subtotalKeys(id);
            Map<List<Object>, Map<String, BigDecimal>> levels = new LinkedHashMap<>();
            if (!keys.isEmpty()) {
                check(grain.containsAll(keys), "METRIC_GRAIN");
                q.setDimensions(keys);
                var subtotals = aggregates.execute(q).getRows();
                scanned += subtotals.size();
                check(subtotals.size() < GROUP_CAP && scanned <= budget, "INCOMPLETE_AGGREGATE");
                for (var row : subtotals) {
                    var tuple =
                            keys.stream().map(key -> typed(row.get(key), types.get(key))).toList();
                    check(
                            !tuple.contains(null)
                                    && levels.putIfAbsent(tuple, metricValues(row, measures))
                                            == null,
                            "METRIC_GROUP");
                }
            }
            q.setDimensions(List.of());
            var grand = aggregates.execute(q).getRows();
            scanned += grand.size();
            check(grand.size() == 1 && scanned <= budget, "INCOMPLETE_AGGREGATE");
            reducer.exact(id, metricValues(grand.getFirst(), measures), levels);
        }
        return new Read("SEMANTIC_GROUP", scanned, model.getYamlSha());
    }

    private static Map<String, BigDecimal> metricValues(
            Map<String, Object> raw, List<JsonNode> measures) {
        var result = new LinkedHashMap<String, BigDecimal>();
        for (var m : measures) {
            String key = m.path("metricCode").asText();
            check(raw.containsKey(key), "METRIC_MISSING");
            result.put(m.path("id").asText(), (BigDecimal) typed(raw.get(key), "decimal"));
        }
        return result;
    }
}

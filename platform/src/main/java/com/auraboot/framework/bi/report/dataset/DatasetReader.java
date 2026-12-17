package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.service.ReportAggregateQueryService;
import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.auraboot.framework.semantic.mapper.AbSemanticMetricMapper;
import com.auraboot.framework.semantic.mapper.AbSemanticModelMapper;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.function.Consumer;
import java.util.function.IntFunction;

@Service
@RequiredArgsConstructor
public class DatasetReader {
    private final NamedQueryService named;
    private final MetaModelService models;
    private final DynamicDataService dynamic;
    private final PermissionEvaluator permissions;
    private final ReportAggregateQueryService aggregates;
    private final AbSemanticModelMapper semanticModels;
    private final AbSemanticMetricMapper semanticMetrics;
    private final com.auraboot.framework.semantic.parser.SemanticYamlParser yaml;
    static final int GROUP_CAP = 1000;
    static final int PAGE = 500;
    static final int ROW_CAP = 50000;

    record Read(String strategy, long scanned, String resource) {}

    Read read(
            JsonNode ds,
            List<JsonNode> measures,
            Map<String, Object> params,
            boolean detail,
            int budget,
            Consumer<Map<String, Object>> sink) {
        var source = ds.path("source");
        var grain = names(ds.path("grain"), null);
        var fields = names(ds.path("fields"), "id");
        var conditions = filters(ds, params);
        check(!grain.isEmpty() && fields.size() <= 128, "DATASET_SHAPE");
        Consumer<Map<String, Object>> projected =
                raw -> {
                    Map<String, Object> row = new LinkedHashMap<>();
                    for (var f : ds.path("fields")) {
                        String id = f.path("id").asText();
                        check(raw.containsKey(id), "FIELD_UNAVAILABLE");
                        Object v = raw.get(id);
                        check(v != null || f.path("nullable").asBoolean(), "NULL_FIELD");
                        row.put(id, typed(v, f.path("type").asText()));
                    }
                    if (conditions.stream().allMatch(c -> c.accepts(row))) sink.accept(row);
                };
        String kind = source.path("kind").asText();
        if ("semantic".equals(kind)) return semantic(ds, measures, grain, conditions, budget, sink);
        check(measures.stream().noneMatch(m -> m.has("metricCode")), "NO_DETAIL_FALLBACK");
        if ("model".equals(kind)) {
            String model = source.path("modelCode").asText();
            if (!permissions.canAction(MetaContext.getCurrentMemberId(), model, "read"))
                throw new AccessDeniedException("Model read denied");
            var metadata = models.findByCodeOrThrow(model);
            check(
                    metadata.getSourceType() == null
                            || "physical".equalsIgnoreCase(metadata.getSourceType()),
                    "SNAPSHOT_DOMAIN");
            var available = models.getModelFields(model).stream().map(f -> f.getCode()).toList();
            check(available.containsAll(fields), "MODEL_FIELD");
            var order = grain.stream().map(k -> SortField.builder().fieldName(k).build()).toList();
            var where =
                    conditions.stream()
                            .map(
                                    c ->
                                            QueryCondition.builder()
                                                    .fieldName(c.field())
                                                    .operator(
                                                            QueryCondition.Operator.fromCode(
                                                                    c.op()))
                                                    .value(c.expected())
                                                    .build())
                            .toList();
            long count =
                    pages(
                            page ->
                                    dynamic.list(
                                            model,
                                            DynamicQueryRequest.builder()
                                                    .pageNum(page)
                                                    .pageSize(PAGE)
                                                    .sortFields(order)
                                                    .conditions(where)
                                                    .build()),
                            budget,
                            projected);
            return new Read("MODEL_PAGE", count, String.valueOf(metadata.getVersion()));
        }
        check("namedQuery".equals(kind), "SNAPSHOT_DOMAIN");
        String code = source.path("queryCode").asText();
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
                !detail
                        && !sums.isEmpty()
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
        return new Read(push ? "SOURCE_GROUP" : "NAMED_PAGE", count, def.fingerprint());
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

    private Read semantic(
            JsonNode ds,
            List<JsonNode> measures,
            List<String> grain,
            List<Predicate> filters,
            int budget,
            Consumer<Map<String, Object>> sink) {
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
        var additive = new HashSet<String>();
        for (var m : definition.getMeasures()) {
            if ("sum".equalsIgnoreCase(m.getAgg())) additive.add(m.getCode());
        }
        var requested = new ArrayList<MetricConfig>();
        for (var measure : measures) {
            String key = measure.path("metricCode").asText();
            String version = measure.path("version").asText();
            boolean current =
                    active.stream()
                            .anyMatch(
                                    m ->
                                            key.equals(m.getCode())
                                                    && version.equals(m.getVersion())
                                                    && "simple"
                                                            .equalsIgnoreCase(m.getMetricType()));
            check(measure.has("metricCode") && current, "METRIC_REVISION");
            boolean sum =
                    definition.getMetrics().stream()
                            .anyMatch(
                                    m ->
                                            key.equals(m.getCode())
                                                    && m.getTypeParams() != null
                                                    && additive.contains(
                                                            m.getTypeParams().get("measure")));
            check(sum, "NON_ADDITIVE_METRIC");
            var metric = new MetricConfig();
            metric.setField(key);
            metric.setAlias(key);
            metric.setAggregation("sum");
            requested.add(metric);
        }
        q.setMetrics(requested);
        q.setFilters(
                filters.stream()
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
                        .toList());
        var rows = aggregates.execute(q).getRows();
        check(rows.size() < GROUP_CAP && rows.size() <= budget, "INCOMPLETE_AGGREGATE");
        for (var raw : rows) {
            Map<String, Object> row = new LinkedHashMap<>();
            for (var key : grain) {
                check(raw.containsKey(key), "SEMANTIC_DIMENSION");
                row.put(key, typed(raw.get(key), types.get(key)));
            }
            for (var m : measures) {
                String key = m.path("metricCode").asText();
                check(raw.get(key) != null, "METRIC_MISSING");
                row.put(m.path("id").asText(), typed(raw.get(key), "decimal"));
            }
            sink.accept(row);
        }
        return new Read("SEMANTIC_GROUP", rows.size(), model.getYamlSha());
    }
}

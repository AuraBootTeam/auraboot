package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.bi.service.ReportAggregateQueryService;
import com.auraboot.framework.meta.dto.AggregateQueryRequest;
import com.auraboot.framework.meta.dto.MetricConfig;
import com.auraboot.framework.semantic.dto.SemanticModelDTO;
import com.auraboot.framework.semantic.mapper.AbSemanticMetricMapper;
import com.auraboot.framework.semantic.mapper.AbSemanticModelMapper;
import com.auraboot.framework.semantic.parser.SemanticYamlParser;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.*;

@Service
@RequiredArgsConstructor
public class SemanticDrill {
    private final AbSemanticModelMapper models;
    private final AbSemanticMetricMapper metrics;
    private final SemanticYamlParser parser;
    private final ReportAggregateQueryService aggregates;

    public record DrillRequest(
            String model,
            String version,
            String metric,
            String metricVersion,
            Map<String, String> filters,
            String dimension) {}

    public record DrillComponent(String measure, String aggregation, String field) {}

    public record DrillGroup(String member, String value) {}

    public record DrillResult(
            String modelRef,
            Map<String, Map<String, String>> dimensions,
            Map<String, String> metricLabel,
            List<DrillComponent> components,
            boolean filtered,
            List<String> available,
            String dimension,
            String total,
            List<DrillGroup> groups) {}

    // The governed query writes an audit record for each aggregation.
    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public DrillResult explore(DrillRequest input) {
        require(
                input != null
                        && input.model() != null
                        && !input.model().isBlank()
                        && input.metric() != null
                        && input.filters() != null
                        && input.filters().size() <= 16,
                422,
                "DRILL_INPUT");
        var q = new AggregateQueryRequest();
        q.setSemanticModelCode(input.model());
        q.setLimit(DatasetReader.GROUP_CAP);
        aggregates.validateAccess(q);
        var tenant = MetaContext.getCurrentTenantId();
        var model =
                models.listActiveByTenant(tenant).stream()
                        .filter(
                                m ->
                                        input.model().equals(m.getCode())
                                                && Objects.equals(input.version(), m.getVersion()))
                        .findFirst()
                        .orElseThrow(() -> new Problem(409, "MODEL_REVISION"));
        var metric =
                metrics.listActiveByModel(tenant, model.getPid()).stream()
                        .filter(
                                m ->
                                        input.metric().equals(m.getCode())
                                                && Objects.equals(
                                                        input.metricVersion(), m.getVersion()))
                        .findFirst()
                        .orElseThrow(() -> new Problem(409, "METRIC_REVISION"));
        var definition = parser.parse(model.getYamlSource());
        var declared =
                definition.getMetrics().stream()
                        .filter(m -> input.metric().equals(m.getCode()))
                        .findFirst()
                        .orElseThrow(() -> new Problem(409, "METRIC_REVISION"));
        require(
                declared.getType().equalsIgnoreCase(metric.getMetricType())
                        && declared.getTypeParams() != null,
                409,
                "METRIC_REVISION");
        var components = components(definition, declared.getType(), declared.getTypeParams());
        var available = dimensions(definition, input);
        var requested = new MetricConfig();
        requested.setField(input.metric());
        requested.setAlias(input.metric());
        q.setMetrics(List.of(requested));
        q.setFilters(
                input.filters().entrySet().stream()
                        .map(
                                pair -> {
                                    var f = new AggregateQueryRequest.FilterConfig();
                                    f.setField(pair.getKey());
                                    f.setOperator("eq");
                                    f.setValue(pair.getValue());
                                    return f;
                                })
                        .toList());
        q.setDimensions(List.of());
        var totals = aggregates.execute(q).getRows();
        require(totals.size() == 1, 422, "INCOMPLETE_AGGREGATE");
        var total = value(totals.getFirst(), input.metric());
        var groups = new ArrayList<DrillGroup>();
        if (input.dimension() != null) {
            q.setDimensions(List.of(input.dimension()));
            var rows = aggregates.execute(q).getRows();
            require(rows.size() < DatasetReader.GROUP_CAP, 422, "INCOMPLETE_AGGREGATE");
            for (var row : rows) {
                require(row.containsKey(input.dimension()), 422, "SEMANTIC_DIMENSION");
                groups.add(
                        new DrillGroup(
                                Objects.toString(row.get(input.dimension()), null),
                                value(row, input.metric())));
            }
            groups.sort(
                    Comparator.comparing(
                            DrillGroup::member, Comparator.nullsLast(Comparator.naturalOrder())));
        }
        Map<String, Map<String, String>> labels = new LinkedHashMap<>();
        for (var d : definition.getDimensions())
            if ("categorical".equals(d.getType()) && d.getLabel() != null)
                labels.put(d.getCode(), d.getLabel());
        return new DrillResult(
                definition.getSemanticModel().getModelRef(),
                labels,
                declared.getLabel(),
                components,
                declared.getFilter() != null && !declared.getFilter().isBlank(),
                available,
                input.dimension(),
                total,
                groups);
    }

    static List<String> dimensions(SemanticModelDTO definition, DrillRequest input) {
        var available = new ArrayList<String>();
        for (var dimension : definition.getDimensions())
            if ("categorical".equals(dimension.getType())) available.add(dimension.getCode());
        for (var filter : input.filters().entrySet())
            require(
                    available.remove(filter.getKey())
                            && filter.getValue() != null
                            && !filter.getValue().isBlank(),
                    422,
                    "SEMANTIC_FILTER");
        require(
                input.dimension() == null || available.contains(input.dimension()),
                422,
                "SEMANTIC_DIMENSION");
        return available;
    }

    static List<DrillComponent> components(
            SemanticModelDTO definition, String type, Map<String, Object> params) {
        var roles =
                switch (type.toLowerCase(Locale.ROOT)) {
                    case "simple" -> List.of("measure");
                    case "ratio" -> List.of("numerator", "denominator");
                    default -> throw new Problem(422, "METRIC_KIND");
                };
        return roles.stream()
                .map(
                        role -> {
                            var measure =
                                    definition.getMeasures().stream()
                                            .filter(m -> m.getCode().equals(params.get(role)))
                                            .findFirst()
                                            .orElseThrow(() -> new Problem(422, "METRIC_MISSING"));
                            var expr = measure.getExpr();
                            var field =
                                    expr == null || expr.isBlank()
                                            ? measure.getFieldRef()
                                            : expr.trim();
                            // Never send arbitrary model expressions or predicates to the browser.
                            if (field != null && !field.matches("[a-zA-Z_][a-zA-Z0-9_]*|\\*"))
                                field = null;
                            return new DrillComponent(measure.getCode(), measure.getAgg(), field);
                        })
                .toList();
    }

    private static String value(Map<String, Object> row, String metric) {
        require(row.containsKey(metric), 422, "METRIC_MISSING");
        return row.get(metric) == null
                ? null
                : new BigDecimal(row.get(metric).toString()).stripTrailingZeros().toPlainString();
    }
}

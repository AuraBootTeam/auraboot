package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.runtime.PublishedMeasureReader;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.framework.semantic.dto.SemanticMetaResponse;
import com.auraboot.framework.semantic.service.SemanticCatalogService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Per-turn, permission-filtered hints. Execution resolves every path again. */
@Service
@RequiredArgsConstructor
public class MetricDiscovery {
    private final RelatedRecordQuery records;
    private final PublishedPageGuide guide;
    private final PublishedMeasureReader reports;
    private final SemanticCatalogService catalog;
    private final UserPermissionService permissions;
    private final ObjectMapper json;
    private static final Set<String> NUMERIC = Set.of("decimal", "number", "integer", "int", "money", "currency");

    public record Brief(String description, Set<String> fields) {}

    public Brief brief(String model, String question) {
        try {
            var root = records.node(MetaContext.getCurrentTenantId(), model);
            var paths = new ArrayList<Map<String, Object>>();
            collect(root, question, List.of(), paths);
            var text = json.writeValueAsString(paths);
            var labels = new java.util.HashSet<String>();
            for (var path : paths) {
                if (path.get("fields") instanceof Map<?, ?> map) {
                    map.keySet().forEach(name -> labels.add(name.toString()));
                }
            }
            return new Brief(text.length() <= 4800 ? text.replace("<", "\\u003c") : "", Set.copyOf(labels));
        } catch (Exception unavailable) {
            return new Brief("", Set.of());
        }
    }

    private void collect(Node node, String question, List<String> path, List<Map<String, Object>> paths) {
        var fields = SetCriterion.definitions(node);
        var chosen = new LinkedHashMap<String, Object>();
        fields.forEach((label, type) -> {
            if (question.contains(label) || label.contains("币种") || NUMERIC.contains(String.valueOf(type))
                    || Set.of("date", "datetime", "timestamp").contains(String.valueOf(type))
                    || type instanceof java.util.Collection<?> options
                    && options.stream().map(String::valueOf).anyMatch(question::contains)) {
                chosen.put(label, type);
            }
        });
        var graph = guide.neighborhood(node.model(), true);
        var children = graph == null || path.size() >= 3 ? List.<PublishedPageGuide.Link>of()
                : graph.links().stream().filter(link -> node.model().equals(link.target())
                && link.sourceLabel() != null && link.fieldLabel() != null).toList();
        paths.add(Map.of("path", path, "object", node.label(), "fields", chosen,
                "children", children.stream().map(MetricDiscovery::label).toList()));
        for (var child : children) {
            if (paths.size() >= 7 || !question.contains(child.sourceLabel())) {
                continue;
            }
            var next = new ArrayList<>(path);
            next.add(label(child));
            collect(records.node(MetaContext.getCurrentTenantId(), child.source()), question, next, paths);
        }
    }

    private static String label(PublishedPageGuide.Link link) {
        return link.sourceLabel() + "（" + link.fieldLabel() + "）";
    }

    static List<String> governed(SemanticMetaResponse catalog, String model,
                                 java.util.function.Predicate<String> permitted) {
        return catalog.getModels().stream().filter(entry -> model.equals(entry.getModelRef()))
                .flatMap(entry -> entry.getMetrics().stream())
                .filter(metric -> metric.getRequiredPermissions() == null
                        || metric.getRequiredPermissions().stream().allMatch(permitted))
                .map(SemanticMetaResponse.MetricMeta::getLabel).filter(java.util.Objects::nonNull)
                .map(labels -> labels.getOrDefault("zh-CN", labels.getOrDefault("en-US", "")))
                .filter(label -> !label.isBlank()).distinct().limit(12).toList();
    }

    Map<String, Object> catalog(Node root, String action) {
        if ("unavailable".equals(action)) {
            return notice("无法核实指定指标的来源、条件或访问权限，未使用其他字段替代。请提供可核对的字段、计算方式和统计范围。");
        }
        if (!Set.of("discover", "clarify").contains(action)) {
            throw new IllegalArgumentException();
        }
        var options = new ArrayList<String>();
        options.add(root.label() + "记录数");
        SetCriterion.definitions(root).forEach((name, type) -> {
            if (NUMERIC.contains(String.valueOf(type))) {
                options.add(name + "（合计、平均、最小、最大）");
            }
        });
        var user = MetaContext.getCurrentUserId();
        var governed = permissions.hasPermission(user, MetaPermission.META_SEMANTIC_USE)
                ? governed(catalog.listCatalog(MetaContext.getCurrentTenantId()), root.model(),
                        permission -> permissions.hasPermission(user, permission)) : List.<String>of();
        var available = reports.discover(root.model(), root.visible());
        var choices = available.stream()
                .map(r -> "《" + r.title() + "》第" + r.generation() + "版 · " + r.label()).toList();
        String lead = "clarify".equals(action) ? "请确认统计口径。尚未计算，不能直接将下列字段当作业务指标。"
                : "当前成员可发现的基础指标";
        return notice(lead + "\n" + String.join("、", options)
                + (governed.isEmpty() ? "" : "\n正式指标目录 · " + String.join("、", governed))
                + (choices.isEmpty() ? "" : "\n可复用的已发布报表（按报表自身范围）\n" + String.join("\n", choices))
                + "\n请明确字段、运算和范围。复用报表请回复“查看《报表名称》原报表指标”。");
    }

    static Map<String, Object> notice(String text) {
        return Map.of("outcome", "metric_notice", "summary", text);
    }

    Map<String, Object> report(Node root, Map<?, ?> scope, String title) {
        // Extension-backed views have no translatable row scope. Only the explicitly selected
        // original publication can run there. Never use this exception for an ad-hoc aggregate.
        if (!Map.of("unavailable", true).equals(scope)
                && !Map.of("keyword", "", "selected", List.of(), "excluded", List.of(),
                        "filters", List.of()).equals(scope)) {
            return notice("报表采用发布时的固定范围。当前列表存在筛选或选择，请先清除条件再查询原报表。");
        }
        var readings = reports.readAll(root.model(), root.visible(), title);
        if (readings == null || readings.isEmpty()) {
            return notice("无法唯一核实该报表、数据或访问权限，未用临时统计代替。");
        }
        var measure = readings.getFirst().measure();
        var version = "《" + measure.title() + "》第" + measure.generation() + "版";
        return Map.of("outcome", "aggregate_result", "dimension", "原报表范围", "scope", version,
                "conditions", "按发布定义和当前成员权限重新计算，未附加列表条件。定义修订 " + measure.revision(),
                "summary", version + " · " + String.join("，", readings.stream().map(r ->
                        r.measure().label() + "为 " + r.value() + r.measure().unit()).toList())
                        + "。按原报表范围重新计算，不应用当前页面筛选。",
                "columns", readings.stream().map(r -> r.measure().label() + " " + r.measure().unit()).toList(),
                "rows", List.of(Map.of("group", version, "values", readings.stream().map(PublishedMeasureReader.Reading::value).toList())));
    }
}

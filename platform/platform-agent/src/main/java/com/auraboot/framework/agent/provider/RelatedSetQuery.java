package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Edge;
import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.dto.SortField;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** Bounded semi-joins over authorized rows. Never compute exclusions from a preview. */
@Service
@RequiredArgsConstructor
public class RelatedSetQuery {
    private final RelatedRecordQuery records;
    private final MetricDiscovery discovery;
    private final MetricExchange exchange;

    MetricExchange.Quote quote(String source, String target, java.time.LocalDate asOf) {
        return exchange.quote(source, target, asOf);
    }

    private final PublishedPageGuide guide;
    private final PageTimelineSource timelines;
    private final DynamicDataService data;
    private final ObjectMapper json;
    private final com.auraboot.framework.meta.service.AggregateQueryService aggregates;
    private static final int PAGE = 100;
    private static final int MAX_ROWS = 5000;

    record Route(List<Node> nodes, List<Edge> edges, PageTimelineSource.Source timeline) {}
    record Rule(Route route, boolean exclude, List<SetCriterion> filters, String caption) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 20)
    public Map<String, Object> execute(Long tenant, Map<String, Object> input) {
        if (tenant == null || !tenant.equals(MetaContext.getCurrentTenantId())
                || MetaContext.getCurrentUserId() == null || MetaContext.getCurrentMemberId() == null
                || !(input.get("page") instanceof String model) || !model.matches("[a-z][a-z0-9_]{0,127}")
                || !(input.get("scope") instanceof Map<?, ?> scope) || input.size() != 3) throw unavailable();
        Node root = records.node(tenant, model);
        if (input.get("metric") instanceof String action) return discovery.catalog(root, action);
        if (input.get("report") instanceof String title) return discovery.report(root, scope, title);
        if (!scope.keySet().equals(Set.of("filters", "selected", "excluded", "keyword"))) throw unavailable();
        if (input.containsKey("inspect")) {
            var path = list(input.get("inspect"), 3);
            Route route;
            try {
                route = route(tenant, root, path);
            } catch (IllegalArgumentException unknownPath) {
                // Return only authorized root definitions. No row access or alternate query.
                var graph = guide.neighborhood(root.model(), true);
                return Map.of("outcome", "definitions", "instruction",
                        "Unknown path. Inspect ONE branch per call, starting with one exact label from next or timelines.",
                        "next", graph == null ? List.of() : RelatedRecordQuery.options(root.model(), graph.links(), Set.of(model)),
                        "timelines", timelines.captions(tenant, model));
            }
            Node node = route.nodes().getLast();
            var view = guide.neighborhood(node.model(), true);
            var visited = new HashSet<String>();
            route.nodes().forEach(n -> visited.add(n.model()));
            return Map.of("outcome", "definitions", "object", node.label(),
                    "fields", SetCriterion.definitions(node), "level", path.size(),
                    "next", view == null || path.size() == 3 || route.timeline() != null ? List.of()
                            : RelatedRecordQuery.options(node.model(), view.links(), visited),
                    "timelines", path.isEmpty() ? timelines.captions(tenant, model) : List.of());
        }
        if (input.get("aggregate") instanceof Map<?, ?> plan) {
            var roots = read(model, scopeConditions(root, scope), keyword(scope));
            return new RelatedAggregation(this, aggregates, tenant, root, roots).execute(plan, scope);
        }
        var now = java.time.Instant.now();
        var rules = new ArrayList<Rule>();
        for (Object raw : list(input.get("rules"), 5)) {
            if (!(raw instanceof Map<?, ?> item) || !item.keySet().equals(Set.of("path", "match", "filters"))
                    || !Set.of("any", "none").contains(item.get("match"))) throw unavailable();
            var path = list(item.get("path"), 3);
            Route route = route(tenant, root, path);
            boolean exclude = "none".equals(item.get("match"));
            var filters = list(item.get("filters"), 6).stream()
                    .map(value -> SetCriterion.parse(route.nodes(), value, now)).toList();
            if (path.isEmpty() && (exclude || filters.isEmpty())) throw unavailable();
            String caption = (path.isEmpty() ? root.label() : (exclude ? "未见" : "存在")
                    + String.join(" → ", path.stream().map(String::valueOf).toList()))
                    + " " + String.join("、", filters.stream().map(SetCriterion::caption).toList());
            rules.add(new Rule(route, exclude, filters, caption.strip()));
        }
        if (rules.isEmpty() || rules.stream().filter(r -> r.route().timeline() != null).count() > 1) throw unavailable();
        bindSharedPaths(rules);
        var base = scopeConditions(root, scope);
        if (!(scope.get("keyword") instanceof String keyword) || keyword.length() > 128) throw unavailable();
        var candidates = read(model, base, keyword);
        int scanned = candidates.size();
        int budget = MAX_ROWS * 2 - scanned;
        rules.sort(Comparator.comparing(r -> r.route().timeline() != null));
        for (Rule rule : rules) {
            List<List<Map<String, Object>>> levels = new ArrayList<>();
            levels.add(candidates);
            var membership = new HashMap<String, Set<String>>();
            for (int i = 1; i < rule.route().nodes().size(); i++) {
                var node = rule.route().nodes().get(i);
                var keys = new HashSet<String>();
                String join = "pid";
                if (rule.route().timeline() != null) {
                    if (candidates.size() > 32) throw unavailable();
                    for (var candidate : candidates) {
                        String pid = (String) candidate.get("pid");
                        var ids = timelines.completeIds(rule.route().timeline(), pid);
                        membership.put(pid, ids);
                        keys.addAll(ids);
                    }
                } else {
                    var edge = rule.route().edges().get(i - 1);
                    if (edge.reverse()) join = edge.field();
                    for (var parent : levels.getLast()) {
                        Object key = parent.get(edge.reverse() ? "pid" : edge.field());
                        if (key instanceof String value && !value.isBlank()) keys.add(value);
                    }
                }
                var rows = readLinked(node.model(), join, keys, budget);
                budget -= rows.size();
                levels.add(rows);
            }
            var ids = matches(rule, levels, membership);
            candidates.removeIf(row -> rule.exclude() == ids.contains(row.get("pid")));
        }
        if (root.title() == null || !root.visible().contains(root.title())) throw unavailable();
        var preview = candidates.stream().limit(20).map(row -> {
            if (!(row.get(root.title()) instanceof String title) || title.isBlank() || title.length() > 200) throw unavailable();
            return title;
        }).toList();
        String range = (!list(scope.get("selected"), 500).isEmpty() ? "当前选中" :
                !base.isEmpty() || !keyword.isEmpty() ? "当前筛选" : "当前列表") + " · " + root.label();
        String conditions = String.join("；", rules.stream().map(Rule::caption).toList());
        String coverage = "仅核对当前成员可见记录，未见匹配不能证明全局不存在。";
        String summary = range + "共核对 " + scanned + " 条，符合条件 " + candidates.size() + " 条。"
                + conditions + "。" + coverage + (preview.isEmpty() ? "" :
                (candidates.size() > preview.size() ? "仅展示前 20 条：" : "匹配记录：") + String.join("、", preview));
        return Map.of("outcome", "set_result", "count", candidates.size(), "scanned", scanned,
                "scope", range, "conditions", conditions, "coverage", coverage, "rows", preview,
                "partial", candidates.size() > preview.size(), "summary", summary, "asOf", now.toString());
    }

    // Positive conditions sharing a branch describe one witness. Never intersect
    // independent root IDs for two predicates on the same child record.
    static void bindSharedPaths(List<Rule> rules) {
        rules.sort(Comparator.comparingInt(r -> r.route().edges().size()));
        for (int i = 0; i < rules.size(); i++) {
            var first = rules.get(i);
            var prefix = first.route().edges();
            if (prefix.isEmpty()) continue;
            for (int j = i + 1; j < rules.size(); j++) {
                var other = rules.get(j);
                var branch = other.route().edges();
                if (branch.isEmpty() || !prefix.getFirst().equals(branch.getFirst())) continue;
                if (first.exclude() || other.exclude() || !prefix.equals(branch.subList(0, prefix.size()))) {
                    throw unavailable();
                }
                var joined = new ArrayList<>(first.filters());
                joined.addAll(other.filters());
                rules.set(j, new Rule(other.route(), false, joined,
                        first.caption() + "，同一记录" + other.caption()));
                rules.remove(i--);
                break;
            }
        }
    }

    private static String keyword(Map<?, ?> scope) {
        if (scope.get("keyword") instanceof String value && value.length() <= 128) return value;
        throw unavailable();
    }

    Route route(Long tenant, Node root, List<?> path) {
        var nodes = new ArrayList<Node>();
        nodes.add(root);
        var edges = new ArrayList<Edge>();
        var visited = new HashSet<>(Set.of(root.model()));
        for (Object token : path) {
            if (!(token instanceof String label) || label.isBlank() || label.length() > 120) throw unavailable();
            Node current = nodes.getLast();
            var view = guide.neighborhood(current.model(), true);
            if (view == null) throw unavailable();
            var matches = RelatedRecordQuery.edges(current.model(), view.links(), label);
            if (matches.isEmpty() && path.size() == 1) {
                var source = timelines.find(tenant, root.model(), label);
                if (source == null) throw unavailable();
                nodes.add(records.node(tenant, source.model()));
                return new Route(nodes, edges, source);
            }
            if (matches.size() != 1) throw unavailable();
            Edge edge = matches.getFirst();
            if (!visited.add(edge.model())) throw unavailable();
            var next = records.node(tenant, edge.model());
            if (!(edge.reverse() ? next : current).visible().contains(edge.field())) throw unavailable();
            nodes.add(next);
            edges.add(edge);
        }
        return new Route(nodes, edges, null);
    }

    // Restrict each authorized read to the preceding frontier. A bad dictionary value
    // on an unrelated record must never influence this list or reveal its existence.
    List<Map<String, Object>> readLinked(String model, String field, Set<String> keys, int budget) {
        var values = new ArrayList<Object>(keys);
        var rows = new ArrayList<Map<String, Object>>();
        for (int start = 0; start < values.size(); start += 250) {
            var batch = values.subList(start, Math.min(start + 250, values.size()));
            var condition = QueryCondition.builder().fieldName(field).operator(QueryCondition.Operator.IN)
                    .values(batch).build();
            for (var row : read(model, List.of(condition), "")) {
                if (!batch.contains(row.get(field)) || rows.size() >= Math.min(MAX_ROWS, budget)) throw unavailable();
                rows.add(row);
            }
        }
        return rows;
    }

    // Propagate keys from the deepest matching rows. Parent predicates run before projecting
    // to their keys so two siblings cannot satisfy predicates on the same path.
    Set<String> matches(Rule rule, List<List<Map<String, Object>>> levels,
                        Map<String, Set<String>> membership) {
        Set<String> keys = new HashSet<>();
        var route = rule.route();
        for (int i = levels.size() - 1; i >= 0; i--) {
            var next = new HashSet<String>();
            Edge up = i > 0 && route.timeline() == null ? route.edges().get(i - 1) : null;
            for (var row : levels.get(i)) {
                if (!(row.get("pid") instanceof String pid)) throw unavailable();
                if (i < levels.size() - 1) {
                    if (route.timeline() != null) {
                        var ids = membership.get(pid);
                        if (ids.stream().noneMatch(keys::contains)) continue;
                    } else {
                        Edge down = route.edges().get(i);
                        if (!keys.contains(row.get(down.reverse() ? "pid" : down.field()))) continue;
                    }
                }
                boolean accepted = true;
                for (var filter : rule.filters()) {
                    if (filter.level() == i && !filter.test(row)) accepted = false;
                }
                if (accepted && row.get(up != null && up.reverse() ? up.field() : "pid") instanceof String key) next.add(key);
            }
            keys = next;
        }
        return keys;
    }

    List<Map<String, Object>> read(String model, List<QueryCondition> filters, String keyword) {
        var rows = new ArrayList<Map<String, Object>>();
        var ids = new HashSet<String>();
        long total = -1;
        for (int page = 1; page <= MAX_ROWS / PAGE; page++) {
            var request = DynamicQueryRequest.builder().pageNum(page).pageSize(PAGE).conditions(filters)
                    .countMode(DynamicQueryRequest.CountMode.exact).keyword(keyword)
                    .sortFields(List.of(SortField.builder().fieldName("pid").build())).build();
            var result = data.list(model, request);
            if (result == null || result.getTotal() == null || result.getRecords() == null) throw unavailable();
            if (page == 1) total = result.getTotal();
            if (total < 0 || total > MAX_ROWS || total != result.getTotal()
                    || result.getRecords().size() != Math.min(PAGE, total - rows.size())) throw unavailable();
            for (var row : result.getRecords()) {
                if (!(row.get("pid") instanceof String id) || !ids.add(id)) throw unavailable();
                rows.add(row);
            }
            if (rows.size() == total) return rows;
        }
        throw unavailable();
    }

    private List<QueryCondition> scopeConditions(Node root, Map<?, ?> scope) {
        Object filters = scope.get("filters");
        if (filters instanceof String raw && raw.length() <= 8192) {
            try {
                filters = json.readValue(raw, List.class);
            } catch (JsonProcessingException invalid) {
                throw unavailable();
            }
        }
        var conditions = new ArrayList<QueryCondition>();
        for (Object item : list(filters, 24)) {
            if (!(item instanceof Map<?, ?> filter) || !Set.of("fieldName", "operator", "value", "values").containsAll(filter.keySet())
                    || !root.visible().contains(filter.get("fieldName"))) throw unavailable();
            var condition = json.convertValue(filter, QueryCondition.class);
            if (condition.getOperator() == null) throw unavailable();
            var values = condition.getValues();
            switch (condition.getOperator()) {
                case IS_NULL, IS_NOT_NULL -> { }
                case BETWEEN, NOT_BETWEEN, IN, NOT_IN -> {
                    if (values == null || values.isEmpty() || values.size() > 500
                            || values.stream().anyMatch(value -> !scalar(value))) throw unavailable();
                    if ((condition.getOperator() == QueryCondition.Operator.BETWEEN
                            || condition.getOperator() == QueryCondition.Operator.NOT_BETWEEN) && values.size() != 2) {
                        throw unavailable();
                    }
                }
                default -> {
                    if (!scalar(condition.getValue())) throw unavailable();
                }
            }
            conditions.add(condition);
        }
        for (String key : List.of("selected", "excluded")) {
            var ids = list(scope.get(key), 500);
            if (ids.isEmpty()) continue;
            if (ids.stream().anyMatch(id -> !(id instanceof String text) || !text.matches("[0-9A-HJKMNP-TV-Z]{26}"))) throw unavailable();
            conditions.add(QueryCondition.builder().fieldName("pid").operator("selected".equals(key)
                    ? QueryCondition.Operator.IN : QueryCondition.Operator.NOT_IN).values(new ArrayList<>(ids)).build());
        }
        return conditions;
    }

    private static boolean scalar(Object value) {
        return value instanceof Number || value instanceof Boolean
                || value instanceof String string && !string.isBlank() && string.length() <= 512;
    }

    private static List<?> list(Object value, int limit) {
        if (value instanceof List<?> items && items.size() <= limit) return items;
        throw unavailable();
    }
}

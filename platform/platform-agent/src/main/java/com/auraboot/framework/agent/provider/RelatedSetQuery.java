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
    private final AnalysisHistory history;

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
                || !(input.get("scope") instanceof Map<?, ?> scope) || input.size() != (input.containsKey("conversation") ? 4 : 3)) throw unavailable();
        Node root = records.node(tenant, model);
        if (input.get("metric") instanceof String action) return discovery.catalog(root, action);
        if (input.get("report") instanceof String title) return discovery.report(root, scope, title);
        if (!scope.keySet().equals(Set.of("filters", "selected", "excluded", "keyword"))) throw unavailable();
        if (Boolean.TRUE.equals(input.get("overview"))) {
            var graph = guide.neighborhood(model, true);
            if (graph == null) throw unavailable();
            var children = new LinkedHashMap<String,Object>();
            var options = RelatedRecordQuery.options(model, graph.links(), Set.of(model));
            if (options.size() > 16) return MetricDiscovery.notice("关联对象过多，请选择更具体的业务页面或口径。");
            for (var option : options) {
                var link = route(tenant, root, List.of(option));
                if (link.edges().size() == 1 && link.edges().getFirst().reverse())
                    children.put(option, SetCriterion.definitions(link.nodes().getLast()));
            }
            return Map.of("outcome","definitions","object",root.label(),"fields",SetCriterion.definitions(root),
                    "children",children,"next",List.copyOf(children.keySet()));
        }
        if (input.get("projection") instanceof Map<?,?> projection) {
            if (!(projection.get("days") instanceof Number days)
                    || !(scope.get("keyword") instanceof String keyword) || keyword.length()>128) throw unavailable();
            var spec = new LinkedHashMap<>(projection);
            spec.remove("days");
            return new ProjectionPlan(this,root,spec).execute(read(model,scopeConditions(root,scope),keyword),
                    days.intValue(),java.time.Instant.now());
        }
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
                    "terminalTimeline", route.timeline() != null,
                    "next", view == null || path.size() == 3 || route.timeline() != null ? List.of()
                            : RelatedRecordQuery.options(node.model(), view.links(), visited),
                    "timelines", path.isEmpty() ? timelines.captions(tenant, model) : List.of());
        }
        String session = input.get("conversation") instanceof String id ? id : "";
        var plan = new LinkedHashMap<>(input);
        plan.remove("conversation");
        String parent = null;
        if (input.get("follow") instanceof Map<?, ?> change) {
            if (session.isBlank()) throw unavailable();
            var source = history.load((String) change.get("reference"), session, model);
            if (!source.plan().get("scope").equals(scope)) throw unavailable();
            var edit = new LinkedHashMap<>(change);
            edit.remove("reference");
            parent = source.id();
            if (edit.size() == 1 && "undo".equals(edit.get("op"))) {
                if (source.parent() == null) throw unavailable();
                source = history.load(source.parent(), session, model);
                parent = source.parent();
                plan = new LinkedHashMap<>(source.plan());
            } else if (edit.size() == 1 && Set.of("history", "refresh").contains(edit.get("op"))) {
                if ("history".equals(edit.get("op"))) {
                    if (!matchesCurrent(source)) return MetricDiscovery.notice("原结果与当前可见数据已不一致。请对刚才的结果重新核算。");
                    var old = new LinkedHashMap<>(source.receipt());
                    old.put("analysisId", source.id());
                    old.put("downloadable", history.downloadable(source.versions().keySet()));
                    var captured = java.time.Instant.parse(old.get("asOf").toString())
                            .truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
                    var time = java.time.format.DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss")
                            .withZone(java.time.ZoneOffset.UTC).format(captured);
                    var summary = old.get("summary").toString().replaceFirst("^重新核算 · ", "");
                    old.put("summary", "历史结果 · " + time + " UTC · " + summary);
                    return old;
                }
                plan = new LinkedHashMap<>(source.plan());
            } else {
                if (!matchesCurrent(source)) return MetricDiscovery.notice("原结果与当前可见数据已不一致。请对刚才的结果重新核算。");
                if ("drill".equals(edit.get("op")) && source.rows().stream().noneMatch(row ->
                        row instanceof Map<?, ?> r && edit.get("group").equals(r.get("group")))) throw unavailable();
                plan = new LinkedHashMap<>(AnalysisRevision.revise(source.plan(), edit));
            }
        }
        var result = evaluate(tenant, root, scope, plan);
        var receipt = new LinkedHashMap<>(result.receipt());
        if ("set_result".equals(receipt.get("outcome")) && plan.get("rules") instanceof List<?> rules
                && !Boolean.TRUE.equals(receipt.get("partial"))
                && List.of("selected","excluded","filters").stream().allMatch(k -> List.of().equals(scope.get(k)))
                && (RepairObservation.supports(root,rules) ||
                    root.fields().entrySet().stream().filter(e -> e.getKey().endsWith("_owner")
                    && root.visible().contains(e.getKey()) && "sys_user".equals(e.getValue().target())).count()==1
                && monitorable(root, rules))) {
            if (RepairObservation.supports(root,rules)) receipt.put("repairWatch",true);
            receipt.put("monitorable",true);
            receipt.put("watchKeyword", scope.get("keyword"));
        }
        if (plan.containsKey("deadline") && !Boolean.TRUE.equals(receipt.get("partial"))) {
            receipt.put("monitorable",true);
            receipt.put("deadlineWatch",true);
            receipt.put("watchKeyword", scope.get("keyword"));
        }
        if (parent != null) receipt.put("summary", "重新核算 · " + receipt.get("summary"));
        if (!session.isBlank()) history.save(session, parent, plan, result.codes(), receipt, result.rows(), result.ids());
        return receipt;
    }

    record Evaluation(Map<String, Object> receipt, List<?> rows, List<String> ids, Set<String> codes, Set<String> contacts) {}

    AnalysisHistory.Snapshot forAction(String id) {
        var source = history.forAction(id);
        if (!"set_result".equals(source.receipt().get("outcome")) || source.ids().isEmpty()
                || source.ids().size() > 20 || Boolean.TRUE.equals(source.receipt().get("partial"))) throw unavailable();
        return source;
    }

    // Only a rolling event date and actual contact types can prove a follow-up.
    private boolean monitorable(Node root, List<?> rules) {
        var negatives = rules.stream().filter(r -> r instanceof Map<?,?> m && "none".equals(m.get("match"))).toList();
        if (negatives.size()!=1 || rules.size()<2 || !(negatives.getFirst() instanceof Map<?,?> rule)
                || !(rule.get("path") instanceof List<?> path) || path.size()!=1
                || !(rule.get("filters") instanceof List<?> filters) || filters.size()!=2) return false;
        var tenant = MetaContext.getCurrentTenantId();
        var timeline = timelines.find(tenant, root.model(), String.valueOf(path.getFirst()));
        if (timeline == null) return false;
        var node = records.node(tenant, timeline.model());
        boolean dated=false, contacted=false;
        for (var raw:filters) {
            if (!(raw instanceof Map<?,?> f) || !"1".equals(String.valueOf(f.get("level")))) return false;
            for (var entry:node.fields().entrySet()) {
                var field=entry.getValue();
                if (!node.visible().contains(entry.getKey()) || !f.get("field").equals(field.label())) continue;
                if (entry.getKey().endsWith("_date") && "days".equals(f.get("op"))) dated=true;
                if (entry.getKey().endsWith("_type") && Set.of("in","eq").contains(f.get("op"))) {
                    var allowed = List.of("call","visit").stream().map(field.choices()::get)
                            .filter(java.util.Objects::nonNull).toList();
                    contacted = java.util.Arrays.stream(f.get("value").toString().split("[,，]"))
                            .map(String::strip).allMatch(allowed::contains);
                }
            }
        }
        return dated && contacted;
    }

    Evaluation observe(AnalysisHistory.Snapshot source) {
        return observe(source,null,true);
    }

    Evaluation observe(AnalysisHistory.Snapshot source,String watch,boolean force) {
        var tenant = MetaContext.getCurrentTenantId();
        var root = records.node(tenant, (String) source.plan().get("page"));
        var result = evaluate(tenant, root, (Map<?, ?>) source.plan().get("scope"), source.plan(),null,watch,force);
        if (!source.versions().keySet().equals(result.codes()) || result.ids().size() > 20) throw unavailable();
        return result;
    }

    Set<String> eligible(AnalysisHistory.Snapshot source) {
        return eligible(source, null);
    }

    Set<String> eligible(AnalysisHistory.Snapshot source, String target) {
        var tenant = MetaContext.getCurrentTenantId();
        var root = records.node(tenant, (String) source.plan().get("page"));
        var result = evaluate(tenant, root, (Map<?, ?>) source.plan().get("scope"), source.plan(), target);
        if (!source.versions().keySet().equals(result.codes())) throw unavailable();
        return new HashSet<>(result.ids());
    }

    private boolean matchesCurrent(AnalysisHistory.Snapshot source) {
        var tenant = MetaContext.getCurrentTenantId();
        var root = records.node(tenant, (String) source.plan().get("page"));
        var current = evaluate(tenant, root, (Map<?, ?>) source.plan().get("scope"), source.plan());
        if (!source.versions().keySet().equals(current.codes()) || !current.ids().equals(source.ids())
                || !current.rows().equals(source.rows())) return false;
        for (String key : List.of("columns", "conditions", "dimension", "scope", "count", "scanned")) {
            if (!java.util.Objects.equals(source.receipt().get(key), current.receipt().get(key))) return false;
        }
        return true;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 20)
    public Map<String, Object> export(String id) {
        var source = history.load(id, null, null);
        if (!matchesCurrent(source)) throw unavailable();
        var result = new LinkedHashMap<>(source.receipt());
        result.put("rows", source.rows());
        return result;
    }

    private Evaluation evaluate(Long tenant, Node root, Map<?, ?> scope, Map<String, Object> input) {
        return evaluate(tenant, root, scope, input, null);
    }

    private Evaluation evaluate(Long tenant, Node root, Map<?, ?> scope, Map<String, Object> input, String target) {
        return evaluate(tenant,root,scope,input,target,null,true);
    }

    private Evaluation evaluate(Long tenant, Node root, Map<?, ?> scope, Map<String, Object> input, String target,String watch,boolean force) {
        var model = root.model();
        var codes = new HashSet<String>();
        codes.add(model);
        var now = java.time.Instant.now();
        var rules = new ArrayList<Rule>();
        for (Object raw : list(input.getOrDefault("rules", List.of()), 5)) {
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
        if(input.get("deadline") instanceof Map<?,?> deadline){
            if(!input.keySet().equals(Set.of("page","scope","deadline"))
                    || !List.of("selected","excluded","filters").stream().allMatch(k -> List.of().equals(scope.get(k)))
                    || !(scope.get("keyword") instanceof String keyword) || keyword.length()>128)throw unavailable();
            var spec=new DeadlinePlan(this,root,deadline);
            var base=scopeConditions(root,scope);
            if(target!=null)base.add(QueryCondition.builder().fieldName("pid").operator(QueryCondition.Operator.IN).values(List.of(target)).build());
            return spec.evaluate(read(model,base,keyword),now,watch,force);
        }
        if (rules.isEmpty() && !input.containsKey("aggregate") || rules.stream().filter(r -> r.route().timeline() != null).count() > 1) throw unavailable();
        rules.forEach(rule -> rule.route().nodes().forEach(n -> codes.add(n.model())));
        bindSharedPaths(rules);
        var base = scopeConditions(root, scope);
        if (!(scope.get("keyword") instanceof String keyword) || keyword.length() > 128) throw unavailable();
        // A confirmed row needs fresh evidence for that row only. Intersect with every
        // existing scope predicate rather than replacing a selection or exclusion.
        if (target != null) {
            if (input.containsKey("aggregate") || input.containsKey("drill")) throw unavailable();
            base.add(QueryCondition.builder().fieldName("pid").operator(QueryCondition.Operator.IN)
                    .values(List.of(target)).build());
        }
        var candidates = read(model, base, keyword);
        if (target != null && candidates.stream().anyMatch(row -> !target.equals(row.get("pid"))))
            throw unavailable();
        int scanned = candidates.size();
        int budget = MAX_ROWS * 2 - scanned;
        rules.sort(Comparator.comparing(r -> r.route().timeline() != null));
        Set<String> contacts = Set.of();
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
            // Retain positive evidence before the negative timeline rule removes matches.
            // Losing visibility or failing a different business predicate never proves contact.
            if (rule.exclude() && rule.route().timeline() != null) contacts = Set.copyOf(ids);
            candidates.removeIf(row -> rule.exclude() == ids.contains(row.get("pid")));
        }
        String drill = "";
        if (input.get("drill") instanceof Map<?, ?> drillTarget) {
            String field = RelatedAggregation.groupField(root, (String) drillTarget.get("field"));
            candidates.removeIf(row -> !drillTarget.get("label").equals(RelatedAggregation.dimension(root, field, row)));
            drill = drillTarget.get("field") + " · " + drillTarget.get("label") + "；";
        }
        var ids = candidates.stream().map(r -> (String) r.get("pid")).sorted().toList();
        if (input.get("aggregate") instanceof Map<?, ?> aggregate) {
            var engine = new RelatedAggregation(this, aggregates, tenant, root, candidates);
            var receipt = engine.execute(aggregate, scope);
            codes.addAll(engine.dependencies);
            receipt.put("conditions", drill + receipt.get("conditions"));
            if (!rules.isEmpty()) receipt.put("conditions", String.join("；", rules.stream().map(Rule::caption).toList())
                    + "；" + receipt.get("conditions"));
            return new Evaluation(receipt, engine.allRows, ids, codes, contacts);
        }
        if (root.title() == null || !root.visible().contains(root.title())) throw unavailable();
        var complete = candidates.stream().map(row -> {
            if (!(row.get(root.title()) instanceof String title) || title.isBlank() || title.length() > 200) throw unavailable();
            return title;
        }).toList();
        var preview = complete.stream().limit(20).toList();
        String range = (!list(scope.get("selected"), 500).isEmpty() ? "当前选中" :
                !base.isEmpty() || !keyword.isEmpty() ? "当前筛选" : "当前列表") + " · " + root.label();
        String conditions = String.join("；", rules.stream().map(Rule::caption).toList());
        String coverage = "仅核对当前成员可见记录，未见匹配不能证明全局不存在。";
        String summary = range + "共核对 " + scanned + " 条，符合条件 " + candidates.size() + " 条。"
                + conditions + "。" + coverage + (preview.isEmpty() ? "" :
                (candidates.size() > preview.size() ? "仅展示前 20 条：" : "匹配记录：") + String.join("、", preview));
        return new Evaluation(Map.of("outcome", "set_result", "count", candidates.size(), "scanned", scanned,
                "scope", range, "conditions", conditions, "coverage", coverage, "rows", preview,
                "partial", candidates.size() > preview.size(), "summary", summary, "asOf", now.toString()), complete, ids, codes, contacts);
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

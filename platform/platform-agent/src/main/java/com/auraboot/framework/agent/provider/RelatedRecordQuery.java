package com.auraboot.framework.agent.provider;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.constant.SystemFieldConstants;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Bounded detail-page traversal. Labels select a declared edge, never a table or SQL expression. */
@Service
@RequiredArgsConstructor
public class RelatedRecordQuery {
    private static final int LIMIT = 20;
    private static final Set<String> MEASURES = Set.of("decimal", "integer", "money", "number", "date",
            "datetime", "timestamp", "percentage", "currency");
    private final DynamicDataService data;
    private final DynamicDataMapper mapper;
    private final PublishedPageGuide guide;
    private final PermissionEvaluator permissions;
    private final DslToolProvider dsl;
    private final PageTimelineSource timelines;

    record Edge(String model, String label, String field, String via, boolean reverse) {}
    record Node(String model, String label, String title, Set<String> visible,
                Map<String, DslToolProvider.FieldSchemaInfo> fields) {}
    record Trail(Map<String, Object> row, Map<String, Object> facts) {}

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 12)
    public Map<String, Object> execute(Long tenant, Map<String, Object> input) {
        if (tenant == null || !tenant.equals(MetaContext.getCurrentTenantId())
                || MetaContext.getCurrentMemberId() == null || MetaContext.getCurrentUserId() == null
                || !(input.get("page") instanceof String model) || !model.matches("[a-z][a-z0-9_]{0,127}")
                || !(input.get("anchor") instanceof String pid) || !pid.matches("[0-9A-HJKMNP-TV-Z]{26}")
                || !(input.get("path") instanceof List<?> path) || path.isEmpty() || path.size() > 3) {
            throw unavailable();
        }
        Node current = node(tenant, model);
        var root = data.getById(model, pid);
        if (root == null || !pid.equals(root.get("pid"))) throw unavailable();
        List<Trail> trails = List.of(new Trail(root, Map.of()));
        Set<String> visited = new HashSet<>(Set.of(model));
        var route = new ArrayList<String>();
        route.add(current.label());
        var semantics = new LinkedHashMap<String, Map<String, String>>();
        boolean partial = false;
        for (Object token : path) {
            if (!(token instanceof String label) || label.isBlank() || label.length() > 120) throw unavailable();
            var view = guide.neighborhood(current.model(), true);
            if (view == null) throw unavailable();
            var candidates = edges(current.model(), view.links(), label);
            PageTimelineSource.Source source = candidates.isEmpty() && path.size() == 1
                    ? timelines.find(tenant, model, label) : null;
            if (candidates.size() > 1) {
                return Map.of("outcome", "clarify", "choices", candidates.stream()
                        .map(e -> e.label() + "（" + e.via() + "）").distinct().toList(),
                        "message", "存在多条关联路径，请先确认关联字段。");
            }
            if (source == null && candidates.isEmpty()) {
                return Map.of("outcome", "unavailable", "route", route,
                        "nextRelations", options(current.model(), view.links(), visited),
                        "message", "当前范围无法确认该关联，请核对业务定义和读取权限。不能据此判断记录不存在。");
            }
            Edge edge = source == null ? candidates.get(0) : new Edge(source.model(), label, "pid", label, false);
            if (!visited.add(edge.model())) throw unavailable();
            Node next = node(tenant, edge.model());
            route.add(edge.label());
            var definitions = new LinkedHashMap<String, String>();
            next.fields().forEach((key, info) -> {
                if (next.visible().contains(key) && !SystemFieldConstants.isSystemField(key)
                        && info.label() != null && info.target() == null && !"reference".equals(info.dataType())
                        && definitions.size() < 24) definitions.put(info.label(), info.dataType());
            });
            semantics.put(edge.label(), definitions);
            if (!edge.reverse() && source == null && !current.visible().contains(edge.field())) throw unavailable();
            String join = edge.reverse() ? edge.field() : "pid";
            if (!next.visible().contains(join)) throw unavailable();
            var byKey = new LinkedHashMap<String, List<Trail>>();
            for (var trail : trails) {
                Object key = trail.row().get(edge.reverse() || source != null ? "pid" : edge.field());
                if (key instanceof String value && !value.isBlank()) {
                    byKey.computeIfAbsent(value, k -> new ArrayList<>()).add(trail);
                } else partial = true;
            }
            if (source != null) {
                var records = timelines.ids(source, pid);
                byKey.clear();
                for (String id : records) byKey.put(id, trails);
                partial = true;
            }
            var matched = new ArrayList<Trail>();
            if (!byKey.isEmpty()) {
                var condition = QueryCondition.builder().fieldName(join).operator(QueryCondition.Operator.IN)
                        .values(new ArrayList<>(byKey.keySet())).build();
                var result = data.list(next.model(), DynamicQueryRequest.builder().pageNum(1).pageSize(LIMIT)
                        .countMode(DynamicQueryRequest.CountMode.exact)
                        .conditions(List.of(condition)).build());
                if (result == null || result.getRecords() == null || result.getTotal() == null) throw unavailable();
                partial |= result.getTotal() > result.getRecords().size();
                for (var row : result.getRecords()) {
                    var parents = byKey.get(row.get(join));
                    if (parents == null) throw unavailable();
                    for (var parent : parents) {
                        if (matched.size() >= LIMIT) { partial = true; break; }
                        var facts = new LinkedHashMap<>(parent.facts());
                        facts.putAll(project(next, row));
                        matched.add(new Trail(row, facts));
                    }
                }
                if (!edge.reverse() && matched.size() < trails.size()) partial = true;
            }
            trails = matched;
            current = next;
        }
        var remaining = path.size() < 3 ? guide.neighborhood(current.model(), true) : null;
        return Map.of("nextRelations", remaining == null ? List.of() : options(current.model(), remaining.links(), visited),
                "outcome", "visible_records", "route", route, "partial", partial,
                "scope", "仅限当前记录和当前成员可见的关联明细，最多20条。不能推断全局缺失或累计重复的上级指标。",
                "visibleFields", semantics, "rows", trails.stream().map(Trail::facts).toList());
    }

    static List<String> options(String from, List<PublishedPageGuide.Link> links, Set<String> visited) {
        List<String> result = new ArrayList<>();
        for (var link : links) {
            boolean reverse = from.equals(link.target());
            if (visited.contains(reverse ? link.source() : link.target())) continue;
            String label = reverse ? link.sourceLabel() : link.targetLabel();
            if (label != null && link.fieldLabel() != null) {
                result.add(label + "（" + link.fieldLabel() + "）");
            }
            if (result.size() == 12) break;
        }
        return result;
    }

    static List<Edge> edges(String from, List<PublishedPageGuide.Link> links, String request) {
        var result = new ArrayList<Edge>();
        for (var link : links) {
            boolean reverse = from.equals(link.target());
            if (!reverse && !from.equals(link.source())) continue;
            String label = reverse ? link.sourceLabel() : link.targetLabel();
            String code = reverse ? link.source() : link.target();
            if (label == null || link.fieldLabel() == null) continue;
            if (label.equals(request) || (label + "（" + link.fieldLabel() + "）").equals(request)) {
                result.add(new Edge(code, label, link.field(), link.fieldLabel(), reverse));
            }
        }
        return result;
    }

    Node node(Long tenant, String code) {
        if (!permissions.canAction(MetaContext.getCurrentMemberId(), code, "read")) throw unavailable();
        var allowed = guide.visibleFields(code);
        if (!allowed.contains("pid")) throw unavailable();
        var rows = mapper.selectByQuery("""
                SELECT m.extension->'extension'->>'displayName' AS label,
                    m.extension->'extension'->>'titleField' AS title, f.code, f.data_type,
                    f.ref_target->>'valueField' AS stored
                FROM ab_meta_model m JOIN ab_meta_model_field_binding b ON b.model_id=m.id AND b.tenant_id=m.tenant_id
                JOIN ab_meta_field f ON f.id=b.field_id AND f.tenant_id=m.tenant_id
                WHERE m.tenant_id=#{params.tenant} AND m.code=#{params.model}
                  AND m.is_current AND m.status='published' AND NOT m.deleted_flag
                  AND f.is_current AND f.status='published' AND NOT f.deleted_flag AND b.visible AND NOT b.deleted_flag
                """, Map.of("tenant", tenant, "model", code));
        if (rows.isEmpty() || !(rows.get(0).get("label") instanceof String label)) throw unavailable();
        Set<String> visible = new HashSet<>(Set.of("pid"));
        for (var row : rows) {
            // DSL entity references default to pid when valueField is omitted.
            if ("reference".equals(row.get("data_type")) && row.get("stored") != null
                    && !"pid".equals(row.get("stored"))) continue;
            if (allowed.contains(row.get("code"))) visible.add((String) row.get("code"));
        }
        return new Node(code, label, (String) rows.get(0).get("title"), visible, dsl.loadModelFieldInfo(tenant, code));
    }

    static Map<String, Object> project(Node node, Map<String, Object> row) {
        var result = new LinkedHashMap<String, Object>();
        for (var entry : node.fields().entrySet()) {
            var info = entry.getValue();
            String field = entry.getKey();
            if (!node.visible().contains(field) || info.label() == null || info.target() != null
                    || SystemFieldConstants.isSystemField(field) || "pid".equals(field) || "reference".equals(info.dataType())) continue;
            Object value = row.get(field);
            if (value == null) continue;
            if (!info.choices().isEmpty()) {
                value = info.choices().get(String.valueOf(value));
                if (value == null) continue;
            } else if (!Objects.equals(field, node.title()) && !MEASURES.contains(info.dataType())) continue;
            if (value instanceof Map || value instanceof List || value.toString().length() > 160) continue;
            if (result.putIfAbsent(node.label() + " · " + info.label(), value) != null) throw unavailable();
            if (result.size() >= 12) throw unavailable();
        }
        if (result.isEmpty()) throw unavailable();
        return result;
    }

    static IllegalArgumentException unavailable() {
        return new IllegalArgumentException("无法安全读取该路径，请核对发布定义、当前记录和访问权限。");
    }
}

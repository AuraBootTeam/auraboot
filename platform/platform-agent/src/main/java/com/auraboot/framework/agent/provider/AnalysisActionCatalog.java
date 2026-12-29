package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.service.CommandExecutor;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.service.FieldPermissionService;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Only simple published L1 creates. No model-supplied command, relationship, recipient or payload.
 */
@Service
@RequiredArgsConstructor
class AnalysisActionCatalog {
    private final JdbcTemplate jdbc;
    private final DslToolProvider dsl;
    private final PublishedPageGuide guide;
    private final RelatedRecordQuery records;
    private final RelatedSetQuery sets;
    private final PageTimelineSource timelines;
    private final FieldPermissionService fields;
    private final DynamicDataService data;
    private final CommandExecutor executor;

    record Binding(
            String command,
            String version,
            String model,
            String title,
            String reference,
            String label,
            String prefix,
            String parent,
            String category,
            String state) {
        boolean deadline(){return state==null && prefix==null;}
        boolean task() {
            return prefix != null;
        }
    }

    Binding resolve(AnalysisHistory.Snapshot source) {
        String model=(String)source.plan().get("page");
        if(!(source.plan().get("deadline") instanceof Map<?,?> spec))return resolve(model);
        var child=new DeadlinePlan(sets,records.node(MetaContext.getCurrentTenantId(),model),spec).action;
        var target=child.node();
        var choices=new ArrayList<Binding>();
        discover(choices,target,Set.of(target.title(),child.reference()),child.reference(),"创建"+target.label(),null,null,null,null);
        if(choices.size()!=1)throw unavailable();
        return choices.getFirst();
    }

    Binding resolve(String model) {
        Long tenant = MetaContext.getCurrentTenantId();
        var root = records.node(tenant, model);
        var choices = new ArrayList<Binding>();
        for (String label : timelines.captions(tenant, model)) {
            var source = timelines.find(tenant, model, label);
            if (source == null) continue;
            var target = records.node(tenant, source.model());
            if (target.title() == null || !target.title().endsWith("_subject")) continue;
            String prefix = target.title().substring(0, target.title().length() - 7);
            if (!choice(target, prefix + "type", "task")
                    || !choice(target, prefix + "status", "open")) continue;
            var required =
                    Set.of(
                            target.title(),
                            prefix + "type",
                            prefix + "status",
                            prefix + "source",
                            prefix + "related_model",
                            prefix + "related_id");
            discover(
                    choices,
                    target,
                    required,
                    prefix + "related_id",
                    "创建跟进任务",
                    prefix,
                    null,
                    null,
                    null);
        }
        if (choices.isEmpty()) {
            // Repeat inspection is available only for a published repair lifecycle with an explicit
            // child reference.
            String state = unique(root, "维修状态");
            String parent = unique(root, "所属设备");
            String category = unique(root, "故障分类");
            if (state != null
                    && parent != null
                    && category != null
                    && choice(root, state, "fixed")
                    && choice(root, state, "checked")
                    && root.fields().get(parent).target() != null) {
                var graph = guide.neighborhood(model, true);
                if (graph == null || graph.partial()) throw unavailable();
                for (var link : graph.links()) {
                    if (!model.equals(link.target()) || !"复检工单".equals(link.fieldLabel())) continue;
                    var target = records.node(tenant, link.source());
                    if (target.title() == null
                            || !model.equals(target.fields().get(link.field()).target())) continue;
                    discover(
                            choices,
                            target,
                            Set.of(target.title(), link.field()),
                            link.field(),
                            "发起复检",
                            null,
                            parent,
                            category,
                            state);
                }
            }
        }
        if (choices.size() > 1 && new HashSet<>(choices).size() == 1) return choices.getFirst();
        if (choices.size() != 1) throw unavailable();
        return choices.getFirst();
    }

    private static boolean choice(RelatedRecordQuery.Node node, String field, String value) {
        return node.visible().contains(field)
                && node.fields().containsKey(field)
                && node.fields().get(field).choices().containsKey(value);
    }

    static String unique(RelatedRecordQuery.Node node, String label) {
        var found =
                node.fields().entrySet().stream()
                        .filter(
                                e ->
                                        node.visible().contains(e.getKey())
                                                && label.equals(e.getValue().label()))
                        .map(Map.Entry::getKey)
                        .toList();
        return found.size() == 1 ? found.getFirst() : null;
    }

    private void discover(
            List<Binding> choices,
            RelatedRecordQuery.Node target,
            Set<String> required,
            String reference,
            String label,
            String prefix,
            String parent,
            String category,
            String state) {
        var allowed = fields.getFieldPermissions(MetaContext.getCurrentMemberId(), target.model());
        if (!allowed.viewableFields().containsAll(required)
                || !allowed.editableFields().containsAll(required)) return;
        var commands =
                jdbc.queryForList(
                        """
                SELECT code, concat(pid, '/', version, '/', row_version) AS stamp, execution_config::text AS config
                  FROM ab_command_definition WHERE tenant_id=? AND model_code=?
                   AND status='published' AND is_current AND NOT deleted_flag AND required_feature IS NULL
                   AND cmd_risk_level='L1' AND execution_config->>'type'=?
                   AND NOT jsonb_exists_any(execution_config, ARRAY['sideEffects','approval','handler','pipeline'])
                 ORDER BY code LIMIT 17
                """,
                        MetaContext.getCurrentTenantId(),
                        target.model(),
                        "create");
        if (commands.size() > 16) throw unavailable();
        if (commands.isEmpty()) throw unavailable();
        for (var row : commands) {
            var config = dsl.parseExecutionConfig(row.get("config"));
            var permissions = dsl.commandPermissions(target.model(), config);
            if (permissions.isEmpty()
                    || !dsl.hasAnyDeclaredPermission(MetaContext.getCurrentUserId(), permissions))
                continue;
            if (!(config.get("inputFields") instanceof List<?> inputs)
                    || !inputs.containsAll(required)) continue;
            choices.add(
                    new Binding(
                            (String) row.get("code"),
                            (String) row.get("stamp"),
                            target.model(),
                            target.title(),
                            reference,
                            label,
                            prefix,
                            parent,
                            category,
                            state));
        }
    }

    record Candidate(String pid, String label, String version, String status, String evidence) {}

    private static boolean pendingTask(String model, Binding binding, Map<String,Object> row) {
        String p = binding.prefix();
        return model.equals(row.get(p+"related_model")) && "task".equals(row.get(p+"type"))
                && !Set.of("done","cancelled").contains(String.valueOf(row.get(p+"status")));
    }

    Set<String> pendingTasks(String model, Binding binding, Set<String> ids) {
        if (!binding.task() && !binding.deadline()) throw unavailable();
        return sets.readLinked(binding.model(), binding.reference(), ids, 500).stream()
                .filter(x -> binding.deadline() || pendingTask(model, binding, x))
                .map(x -> (String) x.get(binding.reference())).collect(java.util.stream.Collectors.toSet());
    }

    Candidate inspect(String model, String pid, Binding binding) {
        var root = records.node(MetaContext.getCurrentTenantId(), model);
        var row = data.getById(model, pid);
        if (row == null
                || !pid.equals(row.get("pid"))
                || root.title() == null
                || !root.visible().contains(root.title())) throw unavailable();
        String label = RelatedAggregation.title(row.get(root.title()));
        String version =
                Objects.requireNonNull(row.getOrDefault("row_version", row.get("rowVersion")))
                        .toString();
        var linked = sets.readLinked(binding.model(), binding.reference(), Set.of(pid), 500);
        if (binding.task()) {
            boolean pending = linked.stream().anyMatch(x -> pendingTask(model, binding, x));
            return new Candidate(
                    pid,
                    label,
                    version,
                    pending ? "duplicate" : "ready",
                    pending ? "已有未完成任务" : "待办 · 关联当前记录");
        }
        if(binding.deadline())return new Candidate(pid,label,version,linked.isEmpty()?"ready":"duplicate",linked.isEmpty()?"核对到期事项":"已有关联任务");
        if (!linked.isEmpty()) return new Candidate(pid, label, version, "duplicate", "已有复检记录");
        if (!"fixed".equals(row.get(binding.state()))
                || !(row.get(binding.parent()) instanceof String parent)
                || !(row.get(binding.category()) instanceof String fault)
                || fault.isBlank())
            return new Candidate(pid, label, version, "conflict", "需已修复并登记设备与故障分类");
        var equipment = root.fields().get(binding.parent()).target();
        var device = records.node(MetaContext.getCurrentTenantId(), equipment);
        var asset = data.getById(equipment, parent);
        if (asset == null
                || !parent.equals(asset.get("pid"))
                || device.title() == null
                || !device.visible().contains(device.title())) throw unavailable();
        long count =
                sets.readLinked(model, binding.parent(), Set.of(parent), 500).stream()
                        .filter(x -> fault.equals(x.get(binding.category())))
                        .count();
        return new Candidate(
                pid,
                label,
                version,
                count >= 2 ? "ready" : "conflict",
                RelatedAggregation.title(asset.get(device.title()))
                        + " · "
                        + fault
                        + " · 可见同类故障 "
                        + count
                        + " 次");
    }

    void ensureVisible(String model, String pid, Binding binding, String result) {
        var source = data.getById(model, pid);
        if (source == null || !pid.equals(source.get("pid"))) throw unavailable();
        if (result != null) {
            var record = data.getById(binding.model(), result);
            if (record == null
                    || !result.equals(record.get("pid"))
                    || !pid.equals(record.get(binding.reference()))) throw unavailable();
        }
    }

    String create(Binding binding, String model, Candidate source, String requestId) {
        var payload = new LinkedHashMap<String, Object>();
        payload.put(binding.title(), (binding.deadline() ? "到期跟进 · " : binding.task() ? "跟进 · " : "复检 · ") + source.label());
        payload.put(binding.reference(), source.pid());
        if (binding.task()) {
            String p = binding.prefix();
            payload.put(p + "type", "task");
            payload.put(p + "status", "open");
            payload.put(p + "related_model", model);
            payload.put(p + "source", "manual");
        }
        var request = new CommandExecuteRequest();
        request.setClientRequestId(requestId);
        request.setPayload(payload);
        request.setAuditContext(Map.of("source", "analysis", "request", requestId));
        var result = executor.execute(binding.command(), request);
        if (result == null
                || result.getData() == null
                || !(result.getData().get("recordPid") instanceof String id)) throw unavailable();
        var stored = data.getById(binding.model(), id);
        if (stored == null
                || !id.equals(stored.get("pid"))
                || !payload.entrySet().stream()
                        .allMatch(e -> e.getValue().equals(stored.get(e.getKey()))))
            throw unavailable();
        return id;
    }
}

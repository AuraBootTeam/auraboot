package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.AnalysisActionCatalog.unique;
import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;
import static com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId;

import com.auraboot.framework.agent.provider.AnalysisActionCatalog.Binding;
import com.auraboot.framework.agent.provider.ObservationStore.Case;
import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Component;

import java.util.*;

/** Read-only evidence for repeated faults. A review request alone proves no outcome. */
@Component
@RequiredArgsConstructor
class RepairObservation {
    private final RelatedRecordQuery records;
    private final RelatedSetQuery sets;
    private final AnalysisHistory history;

    static boolean supports(Node root, List<?> rules) {
        String state = unique(root, "维修状态");
        if (state == null
                || unique(root, "所属设备") == null
                || unique(root, "故障分类") == null
                || !root.fields().get(state).choices().containsKey("checked")) return false;
        var fixed = root.fields().get(state).choices().get("fixed");
        if (fixed == null) return false;
        for (Object r : rules) {
            if (!(r instanceof Map<?, ?> rule)
                    || !List.of().equals(rule.get("path"))
                    || !"any".equals(rule.get("match"))
                    || !(rule.get("filters") instanceof List<?> filters)) continue;
            for (Object item : filters) {
                if (item instanceof Map<?, ?> f
                        && "维修状态".equals(f.get("field"))
                        && Set.of("eq", "in").contains(f.get("op"))
                        && fixed.equals(f.get("value"))) return true;
            }
        }
        return false;
    }

    private String resultField(Binding b) {
        var review = records.node(getCurrentTenantId(), b.model());
        String result = unique(review, "复检结果");
        if (result == null || !"string".equals(review.fields().get(result).dataType()))
            throw unavailable();
        return result;
    }

    Map<String, Object> stamp(String model, Binding b) {
        if (b.task()) throw unavailable();
        var root = records.node(getCurrentTenantId(), model);
        var asset = root.fields().get(b.parent()).target();
        return Map.of(
                "versions",
                history.versions(Set.of(asset, b.model())),
                "command",
                b.version(),
                "result",
                resultField(b));
    }

    record Group(String asset, String fault) {}

    record Evidence(
            String label, String equipment, Group group, Set<String> related, String outcome) {}

    static String outcome(List<Map<String, Object>> reviews, String result) {
        if (reviews.isEmpty()) return "inspection";
        if (reviews.size() != 1) return "uncertain";
        var value = reviews.getFirst().get(result);
        if (value == null || value.toString().isBlank()) return "requested";
        return switch (value.toString().strip()) {
            case "通过" -> "passed";
            case "不通过" -> "rejected";
            default -> "uncertain";
        };
    }

    Map<String, Evidence> read(String model, Binding b, Set<String> ids) {
        String result = resultField(b);
        Node job = records.node(getCurrentTenantId(), model);
        Node device = records.node(getCurrentTenantId(), job.fields().get(b.parent()).target());
        if (job.title() == null
                || !job.visible().contains(job.title())
                || device.title() == null
                || !device.visible().contains(device.title())) throw unavailable();
        var rows = sets.readLinked(model, "pid", ids, 120);
        var parents = new HashSet<String>();
        for (var row : rows) if (row.get(b.parent()) instanceof String key) parents.add(key);
        var assets = new HashMap<String, String>();
        for (var row : sets.readLinked(device.model(), "pid", parents, 120))
            assets.put((String) row.get("pid"), RelatedAggregation.title(row.get(device.title())));
        var groups = new HashMap<Group, Set<String>>();
        for (var row : sets.readLinked(model, b.parent(), assets.keySet(), 500)) {
            if (row.get(b.category()) instanceof String fault && !fault.isBlank()) {
                var group = new Group((String) row.get(b.parent()), fault);
                groups.computeIfAbsent(group, k -> new HashSet<>()).add((String) row.get("pid"));
            }
        }
        var reviews = new HashMap<String, List<Map<String, Object>>>();
        for (var row : sets.readLinked(b.model(), b.reference(), ids, 500))
            reviews.computeIfAbsent((String) row.get(b.reference()), k -> new ArrayList<>())
                    .add(row);
        var evidence = new LinkedHashMap<String, Evidence>();
        for (var row : rows) {
            if (!(row.get(b.parent()) instanceof String asset)
                    || !assets.containsKey(asset)
                    || !(row.get(b.category()) instanceof String fault)
                    || fault.isBlank()) continue;
            String pid = (String) row.get("pid");
            var group = new Group(asset, fault);
            var linked = reviews.getOrDefault(pid, List.of());
            String label = RelatedAggregation.title(row.get(job.title()));
            evidence.put(
                    pid,
                    new Evidence(
                            label,
                            assets.get(asset),
                            group,
                            groups.getOrDefault(group, Set.of()),
                            outcome(linked, result)));
        }
        return evidence;
    }

    static boolean actionable(String status) {
        return Set.of("inspection", "recurring", "inspectionDue").contains(status);
    }

    static List<Case> assess(
            Map<String, Evidence> rows, Set<String> hits, Map<String, Case> previous, long now) {
        var passed = new HashMap<Group, Set<String>>();
        previous.forEach(
                (pid, old) -> {
                    var row = rows.get(pid);
                    if (row != null
                            && "passed".equals(row.outcome())
                            && "passed".equals(old.status())
                            && row.group().equals(old.group())
                            && old.baseline() != null) {
                        passed.computeIfAbsent(row.group(), k -> new HashSet<>())
                                .addAll(old.baseline());
                    }
                });
        var cases = new ArrayList<Case>();
        for (var item : rows.entrySet()) {
            var pid = item.getKey();
            var row = item.getValue();
            Case old = previous.get(pid);
            boolean same = old != null && row.group().equals(old.group());
            String status = row.outcome();
            if (!hits.contains(pid) || row.related().size() < 2) {
                if (!same) continue;
                status = "changed";
            } else if ("inspection".equals(status)
                    && passed.containsKey(row.group())
                    && !passed.get(row.group()).contains(pid)) status = "recurring";
            boolean continued =
                    same
                            && (status.equals(old.status())
                                    || ("reviewDue".equals(old.status())
                                            && "requested".equals(status))
                                    || ("inspectionDue".equals(old.status())
                                            && Set.of("inspection", "recurring").contains(status)));
            long notified = continued ? old.notified() : now;
            int count = continued ? old.reminders() : 0;
            if (Set.of("inspection", "requested", "recurring").contains(status)
                    && now - notified >= 86400) {
                notified = now;
                count++;
            }
            if (count > 0 && actionable(status)) status = "inspectionDue";
            if (count > 0 && "requested".equals(status)) status = "reviewDue";
            Set<String> baseline =
                    "passed".equals(status) ? (continued ? old.baseline() : row.related()) : null;
            cases.add(
                    new Case(
                            pid,
                            row.label(),
                            same ? old.since() : now,
                            status,
                            count,
                            notified,
                            row.group(),
                            baseline));
        }
        return cases;
    }
}

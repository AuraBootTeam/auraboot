package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.application.tenant.MetaContext;
import org.springframework.security.access.AccessDeniedException;
import com.auraboot.framework.meta.security.SqlSafetyUtils;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.util.*;
import java.util.stream.Collectors;

/**
 * Critical Path Method (CPM) implementation for WBS-based project scheduling.
 * <p>
 * Algorithm:
 * 1. Build adjacency graph from dependency field (comma-separated PIDs)
 * 2. Topological sort to ensure DAG processing order
 * 3. Forward pass: compute Earliest Start (ES) and Earliest Finish (EF)
 * 4. Backward pass: compute Latest Start (LS) and Latest Finish (LF)
 * 5. Slack = LS - ES; critical path = nodes with slack == 0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class CriticalPathService {

    private final DynamicDataService dynamicDataService;
    private final PermissionFacade permissionFacade;

    /**
     * Compute critical path for a given model filtered by project ID.
     *
     * @param modelCode       registered model code
     * @param projectIdField  field storing the project FK (e.g. "pm_wbs_project_id")
     * @param projectId       the project record ID to filter by
     * @param durationField   field storing task duration in days (e.g. "pm_wbs_duration_days")
     * @param dependencyField field storing comma-separated predecessor PIDs
     * @return critical path result
     */
    public CriticalPathResult compute(
            String modelCode,
            String projectIdField,
            String projectId,
            String durationField,
            String dependencyField) {

        // Only registered, readable fields may shape the analysis. The model data service
        // applies row scope, data domains and masking before any values enter the graph.
        SqlSafetyUtils.validateIdentifier(projectIdField, "critical-path projectIdField");
        SqlSafetyUtils.validateIdentifier(durationField, "critical-path durationField");
        SqlSafetyUtils.validateIdentifier(dependencyField, "critical-path dependencyField");

        if (!permissionFacade.canAction(MetaContext.getCurrentMemberId(), modelCode, "read")) {
            throw new AccessDeniedException("Model read permission is required for schedule analysis");
        }
        var fields = permissionFacade.getFieldPermissions(MetaContext.getCurrentMemberId(), modelCode);
        if (fields == null || !fields.viewableFields().containsAll(
                Set.of(projectIdField, durationField, dependencyField))) {
            throw new AccessDeniedException("Schedule fields are not readable");
        }
        if (!StringUtils.hasText(projectId)) {
            throw new IllegalArgumentException("projectId is required");
        }
        List<Map<String, Object>> nodes = new ArrayList<>();
        for (int page = 1; ; page++) {
            var result = dynamicDataService.list(modelCode, DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                    .pageNum(page).pageSize(500)
                    .sortFields(List.of(com.auraboot.framework.meta.dto.SortField.builder().fieldName("pid").build()))
                    .conditions(List.of(QueryCondition.builder().fieldName(projectIdField)
                            .operator(QueryCondition.Operator.EQ).value(projectId).build()))
                    .build());
            nodes.addAll(result.getRecords());
            if (result.getRecords().isEmpty() || nodes.size() >= result.getTotal()) break;
        }

        if (nodes.isEmpty()) {
            return CriticalPathResult.empty();
        }

        // 2. Build node map and adjacency
        Map<String, TaskNode> nodeMap = new LinkedHashMap<>();
        for (Map<String, Object> row : nodes) {
            if (!row.containsKey(durationField) || !row.containsKey(dependencyField)) {
                throw new AccessDeniedException("Schedule fields are not readable");
            }
            String id = String.valueOf(row.get("id"));
            int duration = parseDuration(row.get(durationField));
            List<String> deps = parseDependencies(row.get(dependencyField));
            nodeMap.put(id, new TaskNode(id, duration, deps));
        }

        // 3. Topological sort
        List<String> topoOrder;
        try {
            topoOrder = topologicalSort(nodeMap);
        } catch (IllegalStateException e) {
            log.warn("Cycle detected in WBS dependencies for project {}: {}", projectId, e.getMessage());
            return CriticalPathResult.error("Cycle detected in task dependencies");
        }

        // 4. Forward pass
        for (String id : topoOrder) {
            TaskNode node = nodeMap.get(id);
            if (node == null) continue;

            int maxPredEF = 0;
            for (String depId : node.dependencies) {
                TaskNode dep = nodeMap.get(depId);
                if (dep != null) {
                    maxPredEF = Math.max(maxPredEF, dep.ef);
                }
            }
            node.es = maxPredEF;
            node.ef = node.es + node.duration;
        }

        // Find project duration
        int projectDuration = nodeMap.values().stream()
                .mapToInt(n -> n.ef)
                .max()
                .orElse(0);

        // 5. Backward pass
        List<String> reverseOrder = new ArrayList<>(topoOrder);
        Collections.reverse(reverseOrder);

        // Initialize LF to project duration for nodes with no successors
        Set<String> hasSuccessor = new HashSet<>();
        for (TaskNode node : nodeMap.values()) {
            for (String depId : node.dependencies) {
                hasSuccessor.add(depId);
            }
        }
        for (TaskNode node : nodeMap.values()) {
            if (!hasSuccessor.contains(node.id)) {
                node.lf = projectDuration;
                node.ls = node.lf - node.duration;
            }
        }

        // Build successor map for backward pass
        Map<String, List<String>> successors = new HashMap<>();
        for (TaskNode node : nodeMap.values()) {
            for (String depId : node.dependencies) {
                successors.computeIfAbsent(depId, k -> new ArrayList<>()).add(node.id);
            }
        }

        for (String id : reverseOrder) {
            TaskNode node = nodeMap.get(id);
            if (node == null) continue;

            List<String> succs = successors.getOrDefault(id, Collections.emptyList());
            if (!succs.isEmpty()) {
                int minSuccLS = succs.stream()
                        .map(nodeMap::get)
                        .filter(Objects::nonNull)
                        .mapToInt(s -> s.ls)
                        .min()
                        .orElse(projectDuration);
                node.lf = minSuccLS;
                node.ls = node.lf - node.duration;
            }
        }

        // 6. Compute slack and identify critical path
        List<String> criticalPathIds = new ArrayList<>();
        Map<String, Map<String, Integer>> scheduleMap = new LinkedHashMap<>();

        for (TaskNode node : nodeMap.values()) {
            int slack = node.ls - node.es;
            if (slack == 0 && node.duration > 0) {
                criticalPathIds.add(node.id);
            }
            Map<String, Integer> schedule = new HashMap<>();
            schedule.put("es", node.es);
            schedule.put("ef", node.ef);
            schedule.put("ls", node.ls);
            schedule.put("lf", node.lf);
            schedule.put("slack", slack);
            schedule.put("duration", node.duration);
            scheduleMap.put(node.id, schedule);
        }

        return new CriticalPathResult(criticalPathIds, scheduleMap, projectDuration, null);
    }

    private int parseDuration(Object value) {
        if (value == null) return 1; // default 1 day
        try {
            return Math.max(1, ((Number) value).intValue());
        } catch (Exception e) {
            try {
                return Math.max(1, Integer.parseInt(value.toString()));
            } catch (NumberFormatException nfe) {
                return 1;
            }
        }
    }

    private List<String> parseDependencies(Object value) {
        if (value == null) return Collections.emptyList();
        String str = value.toString().trim();
        if (str.isEmpty()) return Collections.emptyList();
        return Arrays.stream(str.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .collect(Collectors.toList());
    }

    private List<String> topologicalSort(Map<String, TaskNode> nodeMap) {
        Map<String, Integer> inDegree = new HashMap<>();
        for (String id : nodeMap.keySet()) {
            inDegree.put(id, 0);
        }
        for (TaskNode node : nodeMap.values()) {
            for (String depId : node.dependencies) {
                if (nodeMap.containsKey(depId)) {
                    // node depends on depId, so depId → node (depId is predecessor)
                    // inDegree of node increases
                }
            }
        }
        // Recount: for each node, count how many predecessors it has (within nodeMap)
        for (TaskNode node : nodeMap.values()) {
            int count = 0;
            for (String depId : node.dependencies) {
                if (nodeMap.containsKey(depId)) count++;
            }
            inDegree.put(node.id, count);
        }

        Queue<String> queue = new LinkedList<>();
        for (Map.Entry<String, Integer> entry : inDegree.entrySet()) {
            if (entry.getValue() == 0) {
                queue.add(entry.getKey());
            }
        }

        // Build successor map
        Map<String, List<String>> successors = new HashMap<>();
        for (TaskNode node : nodeMap.values()) {
            for (String depId : node.dependencies) {
                if (nodeMap.containsKey(depId)) {
                    successors.computeIfAbsent(depId, k -> new ArrayList<>()).add(node.id);
                }
            }
        }

        List<String> result = new ArrayList<>();
        while (!queue.isEmpty()) {
            String id = queue.poll();
            result.add(id);
            for (String succId : successors.getOrDefault(id, Collections.emptyList())) {
                int newDeg = inDegree.get(succId) - 1;
                inDegree.put(succId, newDeg);
                if (newDeg == 0) {
                    queue.add(succId);
                }
            }
        }

        if (result.size() != nodeMap.size()) {
            throw new IllegalStateException("Dependency cycle detected");
        }

        return result;
    }

    // Internal task node for CPM calculation
    private static class TaskNode {
        final String id;
        final int duration;
        final List<String> dependencies;
        int es; // Earliest Start
        int ef; // Earliest Finish
        int ls = Integer.MAX_VALUE; // Latest Start
        int lf = Integer.MAX_VALUE; // Latest Finish

        TaskNode(String id, int duration, List<String> dependencies) {
            this.id = id;
            this.duration = duration;
            this.dependencies = dependencies;
        }
    }

    /**
     * Result of CPM computation.
     */
    public record CriticalPathResult(
            List<String> criticalPathNodeIds,
            Map<String, Map<String, Integer>> scheduleMap,
            int totalDuration,
            String error
    ) {
        public static CriticalPathResult empty() {
            return new CriticalPathResult(Collections.emptyList(), Collections.emptyMap(), 0, null);
        }

        public static CriticalPathResult error(String message) {
            return new CriticalPathResult(Collections.emptyList(), Collections.emptyMap(), 0, message);
        }
    }
}

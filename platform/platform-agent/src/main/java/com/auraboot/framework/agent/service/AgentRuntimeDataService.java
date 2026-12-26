package com.auraboot.framework.agent.service;

import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Persistence boundary for the Agent runtime HTTP API.
 *
 * <p>Controllers express request/response policy only; platform SQL and mapper
 * access stay behind this service-layer boundary.
 */
@Service
@RequiredArgsConstructor
public class AgentRuntimeDataService {

    private final DynamicDataMapper dynamicDataMapper;

    public java.util.Optional<RunProgress> progress(long tenantId, long userId, String pid) {
        var visited = new java.util.HashSet<String>();
        while (pid != null && visited.add(pid)) {
            var rows = dynamicDataMapper.selectByQuery("""
                    SELECT r.pid, r.task_id, r.run_status, r.error_message, r.current_step,
                           (r.metadata::jsonb->>'pauseRequested' = 'true') AS pause_requested,
                           child.pid AS successor
                    FROM ab_agent_run r LEFT JOIN ab_agent_run child
                      ON child.tenant_id = r.tenant_id AND child.task_id = r.task_id
                     AND child.agent_id = r.agent_id AND child.initiator_user_id = r.initiator_user_id
                     AND child.resumed_from = r.pid AND child.pid = r.metadata::jsonb->>'resumedTo'
                    WHERE r.tenant_id = #{params.tenant} AND r.pid = #{params.pid}
                      AND r.initiator_user_id = #{params.actor}
                    """, Map.of("tenant", tenantId, "actor", userId, "pid", pid));
            if (rows.size() != 1) break;
            var row = rows.getFirst();
            if (!"RESUMED".equals(row.get("error_message"))) return java.util.Optional.of(RunProgress.from(row));
            pid = (String) row.get("successor");
        }
        return java.util.Optional.empty();
    }

    public void releasePausedRun(long tenantId, long userId, String pid, String claim) {
        dynamicDataMapper.updateByQuery("""
                UPDATE ab_agent_run SET error_message = 'WAITING_USER', updated_at = CURRENT_TIMESTAMP,
                    metadata = (metadata::jsonb - 'resumeClaim')::text
                WHERE tenant_id = #{params.tenant} AND pid = #{params.pid} AND initiator_user_id = #{params.actor}
                AND run_status = 'pending' AND error_message = 'RESUME_DISPATCHED'
                AND metadata::jsonb->>'resumeClaim' = #{params.claim}
                """, Map.of("tenant", tenantId, "actor", userId, "pid", pid, "claim", claim));
    }

    /** Only the originating user may steer work under their saved execution identity. */
    public boolean requestPause(long tenantId, long userId, String pid) {
        return dynamicDataMapper.updateByQuery("""
                UPDATE ab_agent_run SET metadata = jsonb_set(coalesce(metadata::jsonb, '{}'::jsonb),
                    '{pauseRequested}', 'true'::jsonb)::text, updated_at = CURRENT_TIMESTAMP
                WHERE tenant_id = #{params.tenant} AND pid = #{params.pid} AND initiator_user_id = #{params.actor}
                AND run_status = 'running' AND context_envelope IS NOT NULL AND execution_plan IS NOT NULL
                """, Map.of("tenant", tenantId, "actor", userId, "pid", pid)) == 1;
    }

    public boolean amendPausedStep(long tenantId, long userId, String pid, String instruction) {
        if (instruction == null || instruction.isBlank() || instruction.length() > 2000) return false;
        return dynamicDataMapper.updateByQuery("""
                UPDATE ab_agent_run SET execution_plan = jsonb_set(execution_plan,
                    ARRAY[current_step::text, 'description'],
                    to_jsonb((execution_plan->current_step->>'description') || chr(10) || #{params.note})),
                    updated_at = CURRENT_TIMESTAMP
                WHERE tenant_id = #{params.tenant} AND pid = #{params.pid} AND initiator_user_id = #{params.actor}
                AND run_status = 'pending' AND error_message = 'WAITING_USER'
                AND execution_plan->current_step->>'description' IS NOT NULL
                AND length(execution_plan->current_step->>'description') < 6000
                """, Map.of("tenant", tenantId, "actor", userId, "pid", pid, "note", instruction)) == 1;
    }

    public boolean claimPausedRun(long tenantId, long userId, String pid, String claim) {
        return dynamicDataMapper.updateByQuery("""
                UPDATE ab_agent_run SET error_message = 'RESUME_DISPATCHED', updated_at = CURRENT_TIMESTAMP,
                    metadata = jsonb_set(coalesce(metadata::jsonb, '{}'::jsonb), '{resumeClaim}', to_jsonb(#{params.claim}::text))::text
                WHERE tenant_id = #{params.tenant} AND pid = #{params.pid} AND initiator_user_id = #{params.actor}
                AND run_status = 'pending' AND error_message = 'WAITING_USER'
                """, Map.of("tenant", tenantId, "actor", userId, "pid", pid, "claim", claim)) == 1;
    }

    public List<Map<String, Object>> findRun(long tenantId, String runPid) {
        String sql = "SELECT * FROM ab_agent_run "
                + "WHERE tenant_id = #{params.tenantId} AND pid = #{params.pid}";
        return dynamicDataMapper.selectByQuery(sql, Map.of("tenantId", tenantId, "pid", runPid));
    }

    public List<Map<String, Object>> findTask(long tenantId, String taskPid) {
        String sql = "SELECT * FROM ab_agent_task WHERE tenant_id = #{params.tenantId} "
                + "AND pid = #{params.taskPid} AND deleted_flag = FALSE";
        return dynamicDataMapper.selectByQuery(sql, Map.of("tenantId", tenantId, "taskPid", taskPid));
    }

    public void resetTaskForRetry(String taskPid, int retryCount) {
        Map<String, Object> taskUpdate = new HashMap<>();
        taskUpdate.put("task_status", "todo");
        taskUpdate.put("retry_count", retryCount);
        taskUpdate.put("updated_at", LocalDateTime.now());
        dynamicDataMapper.update("ab_agent_task", taskUpdate, Map.of("pid", taskPid));
    }

    public List<Map<String, Object>> listPendingApprovals(long tenantId) {
        String sql = "SELECT * FROM ab_agent_approval WHERE tenant_id = #{params.tenantId} "
                + "AND approval_status = 'pending' ORDER BY created_at DESC";
        return dynamicDataMapper.selectByQuery(sql, Map.of("tenantId", tenantId));
    }

    public List<Map<String, Object>> listActions(
            long tenantId,
            String runId,
            String targetModel,
            int days) {
        String sql;
        Map<String, Object> params = new HashMap<>();
        params.put("tenantId", tenantId);

        if (runId != null && !runId.isBlank()) {
            sql = "SELECT * FROM ab_agent_action WHERE tenant_id = #{params.tenantId} "
                    + "AND run_id = #{params.runId} ORDER BY executed_at ASC";
            params.put("runId", runId);
        } else if (targetModel != null && !targetModel.isBlank()) {
            sql = "SELECT * FROM ab_agent_action WHERE tenant_id = #{params.tenantId} "
                    + "AND target_model = #{params.targetModel} AND executed_at >= NOW() - INTERVAL '"
                    + days + " days' ORDER BY executed_at DESC LIMIT 100";
            params.put("targetModel", targetModel);
        } else {
            sql = "SELECT * FROM ab_agent_action WHERE tenant_id = #{params.tenantId} "
                    + "AND executed_at >= NOW() - INTERVAL '" + days
                    + " days' ORDER BY executed_at DESC LIMIT 100";
        }

        return dynamicDataMapper.selectByQuery(sql, params);
    }

    public List<Map<String, Object>> findAction(long tenantId, String actionPid) {
        String sql = "SELECT * FROM ab_agent_action "
                + "WHERE tenant_id = #{params.tenantId} AND pid = #{params.pid}";
        return dynamicDataMapper.selectByQuery(
                sql, Map.of("tenantId", tenantId, "pid", actionPid));
    }
}

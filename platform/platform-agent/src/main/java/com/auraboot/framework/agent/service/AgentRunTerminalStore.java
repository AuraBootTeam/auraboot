package com.auraboot.framework.agent.service;

import com.auraboot.framework.behavior.outcome.BehaviorOutcomeEvent;
import com.auraboot.framework.behavior.outcome.BehaviorOutcomePublisher;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Commits run/task persistence boundaries and authoritative terminal execution facts. */
@Service
@Slf4j
@RequiredArgsConstructor
public class AgentRunTerminalStore {
    @org.springframework.beans.factory.annotation.Autowired
    private org.springframework.beans.factory.ObjectProvider<com.auraboot.framework.behavior.service.AnalyticsExecutionSourceService> analyticsSources;
    private final JdbcTemplate jdbc;
    private final DynamicDataMapper data;
    private final BehaviorOutcomePublisher outcomes;

    // Use an independent database view even if the caller has a long-lived transaction.
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
    public void requireRunning(long tenant, String run, String task) {
        var active = jdbc.queryForList("""
                SELECT r.timeout_at IS NULL OR r.timeout_at > clock_timestamp()
                FROM ab_agent_run r JOIN ab_agent_task t ON t.tenant_id=r.tenant_id AND t.pid=r.task_id
                WHERE r.tenant_id=? AND r.pid=? AND t.pid=? AND NOT t.deleted_flag
                  AND r.run_status='running' AND t.task_status='in_progress'
                """, Boolean.class,tenant,run,task);
        if (active.size()!=1) throw new java.util.concurrent.CancellationException("Agent run no longer active");
        if (!Boolean.TRUE.equals(active.getFirst())) throw new java.util.concurrent.CancellationException("Agent run exceeded timeout");
    }

    public boolean heartbeat(long tenant, String run, String task) {
        return jdbc.update("""
                UPDATE ab_agent_run r SET updated_at=clock_timestamp()
                FROM ab_agent_task t
                WHERE r.tenant_id=? AND r.pid=? AND r.task_id=? AND r.run_status='running'
                  AND t.tenant_id=r.tenant_id AND t.pid=r.task_id AND NOT t.deleted_flag
                  AND t.task_status='in_progress' AND (r.timeout_at IS NULL OR r.timeout_at > clock_timestamp())
                """,tenant,run,task)==1;
    }

    /** Recover only abandoned dispatches. The parent row lock serializes this update with admission. */
    public int recoverAbandonedResume(long tenantId, String source) {
        return jdbc.update("""
                UPDATE ab_agent_run r SET error_message = 'WAITING_USER', updated_at = CURRENT_TIMESTAMP,
                    metadata = (r.metadata::jsonb - 'resumeClaim')::text
                WHERE r.tenant_id = ? AND r.pid = ? AND r.run_status = 'pending' AND r.error_message = 'RESUME_DISPATCHED'
                  AND r.updated_at < CURRENT_TIMESTAMP - (? * INTERVAL '1 minute')
                  AND r.metadata::jsonb->>'resumeClaim' IS NOT NULL
                  AND EXISTS (SELECT 1 FROM ab_agent_task t WHERE t.tenant_id = r.tenant_id AND t.pid = r.task_id
                      AND NOT t.deleted_flag AND t.task_status = 'in_progress')
                  AND NOT EXISTS (SELECT 1 FROM ab_agent_run c WHERE c.tenant_id = r.tenant_id
                      AND c.task_id = r.task_id AND c.resumed_from = r.pid)
                """, tenantId, source, RunLifecycleService.STALE_RUN_THRESHOLD_MINUTES);
    }

    /** Creates a run and updates its owning task atomically; admission is not an execution-start fact. */
    @Transactional
    public void create(Long tenantId, String runPid, String taskPid,
                       Map<String, Object> run, Map<String, Object> taskUpdate) {
        createScoped(tenantId, runPid, taskPid, run, taskUpdate, false, null);
    }

    @Transactional
    public void createClaimed(Long tenantId, String runPid, String taskPid, Map<String, Object> run,
                              Map<String, Object> taskUpdate, int limit) {
        if (!(run.get("resumed_from") instanceof String)) throw new IllegalArgumentException("Missing pause source");
        createScoped(tenantId, runPid, taskPid, run, taskUpdate, false, limit);
    }

    /** Admits only the first run, including recovery after task creation without dispatch. */
    @Transactional
    public void createInitialAnalyticsRun(Long tenantId, String runPid, String taskPid,
                                          Map<String, Object> run, Map<String, Object> taskUpdate) {
        createScoped(tenantId, runPid, taskPid, run, taskUpdate, true, null);
    }

    public static final class AnalyticsRunAlreadyAdmitted extends RuntimeException {
        public AnalyticsRunAlreadyAdmitted() {
            super("This execution request already has a task with a run. Check its current status before retrying execution.");
        }
    }

    private void createScoped(Long tenantId, String runPid, String taskPid,
                              Map<String, Object> run, Map<String, Object> taskUpdate, boolean initialAnalytics, Integer claimedLimit) {
        if (!java.util.Objects.equals(tenantId, run.get("tenant_id"))
                || !java.util.Objects.equals(runPid, run.get("pid"))
                || !java.util.Objects.equals(taskPid, run.get("task_id"))) {
            throw new IllegalArgumentException("Run identity does not match its persistence scope");
        }
        List<Map<String, Object>> tasks = jdbc.queryForList("""
                SELECT pid, task_status FROM ab_agent_task
                WHERE tenant_id = ? AND pid = ? AND deleted_flag = FALSE
                FOR UPDATE
                """, tenantId, taskPid);
        if (tasks.size() != 1) throw new IllegalStateException("Run task is unavailable");
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("Run creation requires a transaction");
        }
        if (run.get("resumed_from") instanceof String source) {
            if ("cancelled".equals(tasks.getFirst().get("task_status"))) {
                throw new IllegalStateException("Cannot resume a cancelled task");
            }
            var parents = jdbc.queryForList("""
                    SELECT run_status, error_message, initiator_user_id, actor_user_id,
                           metadata::jsonb->>'resumeClaim' AS claim FROM ab_agent_run
                    WHERE tenant_id = ? AND task_id = ? AND pid = ? AND agent_id = ? FOR UPDATE
                    """, tenantId, taskPid, source, run.get("agent_id"));
            if (parents.size() != 1 || "cancelled".equals(parents.getFirst().get("run_status"))) {
                throw new IllegalStateException("Resume source unavailable");
            }
            var parent = parents.getFirst();
            String marker = String.valueOf(parent.get("error_message"));
            if (claimedLimit != null || Set.of("WAITING_USER", "RESUME_DISPATCHED", "RESUMED").contains(marker) || parent.get("claim") != null) {
                if (claimedLimit == null || !"pending".equals(parent.get("run_status")) || !"in_progress".equals(tasks.getFirst().get("task_status"))
                        || !"RESUME_DISPATCHED".equals(marker) || !runPid.equals(parent.get("claim"))
                        || parent.get("initiator_user_id") == null
                        || !java.util.Objects.equals(parent.get("initiator_user_id"), run.get("initiator_user_id"))
                        || !java.util.Objects.equals(parent.get("actor_user_id"), run.get("actor_user_id"))) {
                    throw new IllegalStateException("Resume claim or identity mismatch");
                }
                // Competing paused tasks share the same tenant/agent slot pool.
                jdbc.queryForList("SELECT pg_advisory_xact_lock(hashtextextended(?::text, 0))",
                        "resume:" + tenantId + ":" + run.get("agent_id"));
                int active = jdbc.queryForObject("""
                        SELECT count(*) FROM ab_agent_run WHERE tenant_id = ? AND agent_id = ? AND run_status = 'running'
                        """, Integer.class, tenantId, run.get("agent_id"));
                if (active >= claimedLimit) throw new IllegalStateException("No capacity to resume");
                jdbc.update("""
                        UPDATE ab_agent_run SET error_message = 'RESUMED', updated_at = CURRENT_TIMESTAMP,
                            metadata = jsonb_set(metadata::jsonb - 'resumeClaim', '{resumedTo}', to_jsonb(?::text))::text
                        WHERE tenant_id = ? AND pid = ?
                        """, runPid, tenantId, source);
            }
        }
        if (initialAnalytics) {
            var bindings = jdbc.queryForList("""
                    SELECT task_pid FROM ab_analytics_task_execution WHERE tenant_id = ? AND task_pid = ?
                    """, tenantId, taskPid);
            if (bindings.size() != 1) throw new IllegalStateException("Analytics task provenance is unavailable");
            // The owning task lock serializes this check with every run insertion.
            var admitted = jdbc.queryForList("""
                    SELECT pid FROM ab_agent_run WHERE tenant_id = ? AND task_id = ? LIMIT 1
                    """, tenantId, taskPid);
            if (!admitted.isEmpty()) throw new AnalyticsRunAlreadyAdmitted();
        }
        if (data.insert("ab_agent_run", run) != 1
                || data.update("ab_agent_task", taskUpdate,
                Map.of("tenant_id", tenantId, "pid", taskPid)) != 1) {
            throw new IllegalStateException("Run creation did not persist exactly one run/task pair");
        }
    }

    /** Records admission to plan execution, independently from the earlier run-row creation. */
    @Transactional
    public void started(Long tenantId, String runPid, String taskPid) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT r.actor_user_id, r.principal_type, r.run_status, t.description, t.input_data,
                       a.binding AS analytics_binding, a.goal AS analytics_goal
                FROM ab_agent_run r JOIN ab_agent_task t
                  ON t.pid = r.task_id AND t.tenant_id = r.tenant_id
                LEFT JOIN ab_analytics_task_execution a ON a.tenant_id = t.tenant_id AND a.task_pid = t.pid
                WHERE r.tenant_id = ? AND r.pid = ? AND t.pid = ? AND t.deleted_flag = FALSE
                FOR UPDATE OF r, t
                """, tenantId, runPid, taskPid);
        if (rows.size() != 1) throw new IllegalStateException("Run/task relationship is unavailable");
        Map<String, Object> row = rows.get(0);
        if (!"running".equals(row.get("run_status"))) {
            throw new IllegalStateException("Run is not admitted for execution");
        }
        Object actor = row.get("actor_user_id");
        Map<String, Object> props = new java.util.LinkedHashMap<>();
        props.put("taskPid", taskPid);
        props.put("principalType", row.get("principal_type") == null ? "unknown" : row.get("principal_type"));
        String analysisId = null;
        String adoptionEventId = null;
        try {
            var json = new com.fasterxml.jackson.databind.ObjectMapper();
            var input = json.readTree(row.get("input_data") == null ? "{}" : row.get("input_data").toString());
            var binding = input.get("analyticsExecution");
            Object authoritativeValue = row.get("analytics_binding");
            if (binding != null || authoritativeValue != null) {
                if (binding == null || authoritativeValue == null
                        || !json.readTree(authoritativeValue.toString()).equals(binding)) {
                    throw new IllegalStateException("Analytics task has no matching server-owned execution binding");
                }
                var source = analyticsSources.getObject().resolve(binding.path("adoptionPid").asText());
                if (!json.valueToTree(source.binding()).equals(binding)
                        || !java.util.Objects.equals(source.goal(), row.get("analytics_goal"))
                        || !java.util.Objects.equals(source.goal(), row.get("description"))
                        || !java.util.Objects.equals(source.goal(), input.path("userMessage").asText())
                        || !java.util.Objects.equals(String.valueOf(actor), String.valueOf(source.binding().get("actorUserId")))) {
                    throw new IllegalStateException("Analytics task binding changed before execution");
                }
                props.put("analyticsExecution", source.binding());
                analysisId = String.valueOf(source.binding().get("analysisId"));
                adoptionEventId = UUID.nameUUIDFromBytes((tenantId + ":" + actor + ":analytics_suggestion_adopted:"
                        + source.binding().get("adoptionPid")).getBytes(StandardCharsets.UTF_8)).toString();
            }
        } catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
            throw new IllegalStateException("Task execution input is invalid", invalid);
        }
        outcomes.publish(BehaviorOutcomeEvent.builder()
                .tenantId(tenantId).userId(actor == null ? null : Long.valueOf(actor.toString()))
                .eventId(UUID.nameUUIDFromBytes((tenantId + ":" + runPid + ":started")
                        .getBytes(StandardCharsets.UTF_8)).toString())
                .eventName("agent_execution_started").runId(runPid).interactionId(analysisId).causedByEventId(adoptionEventId)
                .targetType("agent_run").targetKey(runPid)
                .props(props)
                .build());
    }

    @Transactional
    public boolean complete(Long tenantId, String runPid, String taskPid,
                            Map<String, Object> runUpdate, Map<String, Object> taskUpdate,
                            Runnable committedSignal) {
        return completeScoped(tenantId, runPid, taskPid, runUpdate, taskUpdate, committedSignal, false);
    }

    /** Completes an approval-paused run without overwriting a concurrently resumed run. */
    @Transactional
    public boolean failPendingApproval(Long tenantId, String runPid, String taskPid, String reason) {
        var now = java.time.LocalDateTime.now();
        // Named chat uses its turn ID as the approval run reference, without a durable run row.
        // Require the server-owned task provenance; a missing durable run alone is never enough.
        var chatTasks = jdbc.queryForList("""
                SELECT t.task_status FROM ab_agent_task t
                WHERE t.tenant_id = ? AND t.pid = ? AND t.deleted_flag = FALSE
                  AND t.assignee_type = 'ai'
                  AND t.input_data::jsonb->>'turnId' = ?
                  AND t.input_data::jsonb->>'conversationId' IS NOT NULL
                  AND t.input_data::jsonb->>'agentCode' = t.assignee_id
                  AND NOT EXISTS (SELECT 1 FROM ab_agent_run r WHERE r.tenant_id = ? AND r.pid = ?)
                FOR UPDATE OF t
                """, tenantId, taskPid, runPid, tenantId, runPid);
        if (chatTasks.size() == 1) {
            return jdbc.update("""
                    UPDATE ab_agent_task SET task_status = 'failed', completed_at = ?, updated_at = ?
                    WHERE tenant_id = ? AND pid = ? AND task_status = 'in_progress'
                    """, now, now, tenantId, taskPid) == 1;
        }
        return completeScoped(tenantId, runPid, taskPid,
                Map.of("run_status", "failed", "error_message", reason, "completed_at", now, "updated_at", now),
                Map.of("task_status", "blocked", "updated_at", now), () -> {}, true);
    }

    private boolean completeScoped(Long tenantId, String runPid, String taskPid,
                                   Map<String, Object> runUpdate, Map<String, Object> taskUpdate,
                                   Runnable committedSignal, boolean pendingApproval) {
        String status = String.valueOf(runUpdate.get("run_status"));
        String taskStatus = switch (status) {
            case "success" -> "done";
            case "failed" -> "blocked";
            case "cancelled" -> "cancelled";
            default -> "";
        };
        if (taskStatus.isEmpty() || !taskStatus.equals(taskUpdate.get("task_status"))) {
            throw new IllegalArgumentException("Invalid run/task completion status pair");
        }
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT r.run_status, r.actor_user_id, r.principal_type,
                       started.event_id AS started_event_id,
                       started.interaction_id AS started_interaction_id
                FROM ab_agent_run r JOIN ab_agent_task t
                  ON t.pid = r.task_id AND t.tenant_id = r.tenant_id
                LEFT JOIN LATERAL (
                    SELECT o.event_id, o.interaction_id FROM ab_behavior_outcome_outbox o
                    WHERE o.tenant_id = r.tenant_id AND o.run_id = r.pid
                      AND o.event_name = 'agent_execution_started'
                    ORDER BY o.id LIMIT 1
                ) started ON TRUE
                WHERE r.tenant_id = ? AND r.pid = ? AND t.pid = ?
                  AND t.deleted_flag = FALSE
                FOR UPDATE OF r, t
                """, tenantId, runPid, taskPid);
        if (rows.size() != 1) throw new IllegalStateException("Run/task relationship is unavailable");
        Map<String, Object> row = rows.get(0);
        String previous = String.valueOf(row.get("run_status"));
        if (Set.of("success", "failed", "cancelled").contains(previous)) return false;
        if ("cancelled".equals(status) && !"running".equals(previous)) return false;
        if (pendingApproval) {
            if (!"pending".equals(previous)) return false;
        } else if (!"running".equals(previous)) {
            throw new IllegalStateException("Run is not executing");
        }
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("Run completion requires a transaction");
        }
        if (data.update("ab_agent_run", runUpdate, Map.of("tenant_id", tenantId, "pid", runPid)) != 1
                || data.update("ab_agent_task", taskUpdate, Map.of("tenant_id", tenantId, "pid", taskPid)) != 1) {
            throw new IllegalStateException("Run/task completion did not update exactly one pair");
        }
        Object actor = row.get("actor_user_id");
        Long actorId = actor == null ? null : Long.valueOf(actor.toString());
        String eventId = UUID.nameUUIDFromBytes((tenantId + ":" + runPid + ":terminal")
                .getBytes(StandardCharsets.UTF_8)).toString();
        boolean inserted = outcomes.publish(BehaviorOutcomeEvent.builder()
                .tenantId(tenantId).userId(actorId).eventId(eventId)
                .eventName("agent_execution_completed").runId(runPid)
                .causedByEventId((String) row.get("started_event_id"))
                .interactionId((String) row.get("started_interaction_id"))
                .targetType("agent_run").targetKey(runPid)
                .props(Map.of("status", status, "taskPid", taskPid,
                        "principalType", row.get("principal_type") == null ? "unknown" : row.get("principal_type")))
                .build());
        if (!inserted) throw new IllegalStateException("Execution outcome already exists for a running run");
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                try {
                    committedSignal.run();
                } catch (RuntimeException error) {
                    // State is committed; polling remains authoritative if the in-process signal fails.
                    log.error("Committed run completion signal failed: runPid={}", runPid, error);
                }
            }
        });
        return true;
    }

    /** The scheduler's candidate list is advisory. A heartbeat may have won since the scan. */
    @Transactional
    public boolean failStale(long tenant, String run, String task, Runnable signal) {
        int minutes = RunLifecycleService.STALE_RUN_THRESHOLD_MINUTES;
        var rows = jdbc.queryForList("""
                SELECT r.metadata::jsonb->'pendingCommand' IS NOT NULL AS interrupted,
                       greatest(0, extract(epoch FROM (CURRENT_TIMESTAMP - r.started_at))*1000)::bigint AS elapsed
                FROM ab_agent_run r JOIN ab_agent_task t ON t.tenant_id=r.tenant_id AND t.pid=r.task_id
                WHERE r.tenant_id=? AND r.pid=? AND t.pid=? AND NOT t.deleted_flag
                  AND r.run_status='running' AND t.task_status='in_progress'
                  AND r.updated_at < CURRENT_TIMESTAMP - (? * interval '1 minute')
                FOR UPDATE OF r,t
                """, tenant, run, task, minutes);
        if (rows.isEmpty()) return false;
        var row = rows.getFirst();
        String reason = "Run stalled — no heartbeat for " + minutes + " minutes";
        if (Boolean.TRUE.equals(row.get("interrupted"))) {
            boolean recovered = reconcileCommand(tenant, run);
            reason = recovered ? "PARTIAL: Original command receipt recovered. Review remaining steps."
                    : "PARTIAL: Interrupted command. Check existing actions and business records before continuing.";
        }
        LocalDateTime now = LocalDateTime.now();
        return completeScoped(tenant, run, task, Map.of("run_status", "failed", "error_message", reason,
                        "duration_ms", row.get("elapsed"), "completed_at", now, "updated_at", now),
                Map.of("task_status", "blocked", "completed_at", now, "updated_at", now), signal, false);
    }

    // No dispatch or invented undo data. If the original writer persisted the action, its PID wins.
    private boolean reconcileCommand(long tenant, String run) {
        return jdbc.update("""
                INSERT INTO ab_agent_action (tenant_id,pid,run_id,step_index,command_code,action_code,
                    target_model,target_record_pid,actor_user_id,actor_member_id,initiator_user_id,initiator_member_id,
                    action_type,action_status,command_result,affected_count,reversal_mode,transaction_scope,
                    side_effect_type,intent_summary,executed_at,artifact_refs)
                SELECT r.tenant_id,p->>'action',r.pid,(p->>'step')::int,i.command_code,'command.receipt',
                    p->>'model',i.outcome->>'recordPid',r.actor_user_id,r.actor_member_id,r.initiator_user_id,r.initiator_member_id,
                    'read','success','replayed',0,'irreversible','read_only','none',
                    'Recovered the original command receipt',CURRENT_TIMESTAMP,
                    jsonb_build_array(jsonb_build_object('type','record','modelCode',p->>'model','recordPid',i.outcome->>'recordPid'))
                FROM ab_agent_run r
                CROSS JOIN LATERAL (SELECT r.metadata::jsonb->'pendingCommand' AS p) journal
                JOIN ab_idempotency_record i ON i.tenant_id=r.tenant_id AND i.command_code=p->>'command'
                  AND i.client_request_id=i.command_code || ':' || (p->>'request')
                WHERE r.tenant_id=? AND r.pid=? AND i.status='completed' AND i.expires_at>CURRENT_TIMESTAMP
                  AND length(p->>'model') BETWEEN 1 AND 100 AND length(p->>'action')=26
                  AND (p->>'step') ~ '^[0-9]{1,9}$'
                  AND coalesce(i.outcome->>'success','true')='true'
                  AND coalesce(i.outcome->>'failedCount','0')='0'
                  AND jsonb_typeof(i.outcome->'recordPid')='string'
                  AND length(i.outcome->>'recordPid') BETWEEN 1 AND 64 AND trim(i.outcome->>'recordPid') <> ''
                ON CONFLICT (pid) DO NOTHING
                """, tenant, run) == 1;
    }
}

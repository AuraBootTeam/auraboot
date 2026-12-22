package com.auraboot.framework.agent.identity;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.automation.EmployeeAuditScope;
import com.auraboot.framework.automation.EmployeeHandoffFailures;
import com.auraboot.framework.automation.entity.Automation;
import com.auraboot.framework.automation.entity.AutomationLog;
import com.auraboot.framework.automation.mapper.AutomationLogMapper;
import com.auraboot.framework.automation.mapper.AutomationMapper;
import com.auraboot.framework.automation.workflow.AutomationWorkflowRuntime;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Durable, operator-initiated retry of the two local effects only. Never replays the business command. */
@Service
@RequiredArgsConstructor
public class EmployeeHandoffRecovery implements EmployeeHandoffFailures {
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final AutomationMapper rules;
    private final AutomationLogMapper logs;
    private final EmployeeEventAuthority authority;
    private final org.springframework.beans.factory.ObjectProvider<AutomationWorkflowRuntime> workflow;

    public record QueueItem(String failurePid, String ruleName, String employeeName,
                            String failedAt, boolean enabled, String recoveredAt, String receiptPid) {}
    public record QueuePage(java.util.List<QueueItem> items, boolean more) {}

    public record HistoryItem(String failurePid, String receiptPid, String auditPid, String taskPid,
                              String recordedAt) {}
    public record HistoryPage(java.util.List<HistoryItem> items, boolean more) {}

    /** Read the business audit independently of expiring automation logs and tickets. */
    @Transactional(readOnly = true)
    public HistoryPage history(int page, String taskPid, String failurePid, Instant beforeAt, String beforePid) {
        Long tenant = MetaContext.getCurrentTenantId();
        Long human = MetaContext.getCurrentUserId();
        Long member = MetaContext.getCurrentMemberId();
        if (tenant == null || human == null || member == null || ExecutionPrincipalContext.current().isPresent())
            throw denied();
        if (page < 0 || page > 1000000) throw new IllegalArgumentException("Invalid history page");
        if ((beforeAt == null) != (beforePid == null) || (beforeAt != null && page != 0))
            throw new IllegalArgumentException("Use a complete cursor without a page offset");
        String sql = """
                SELECT payload_json->'_handoffRecovery'->>'failurePid',
                       payload_json->'_handoffRecovery'->>'receiptPid', pid,
                       payload_json->>'recordPid', created_at
                FROM ab_drt_action_audit
                WHERE tenant_id=? AND action_type='write_audit'
                  AND payload_json->'_handoffRecovery' IS NOT NULL
                  AND payload_json->'_handoffRecovery'->>'initiator'=?
                  AND payload_json->'_handoffRecovery'->>'member'=?
                  AND payload_json->'_handoffRecovery'->>'environment'=?
                """;
        var args = new java.util.ArrayList<Object>();
        args.add(tenant);
        args.add(human.toString());
        args.add(member.toString());
        args.add(String.valueOf(MetaContext.getCurrentEnvironmentId()));
        if (taskPid != null && !taskPid.isBlank()) {
            sql += " AND payload_json->>'recordPid'=?";
            args.add(taskPid.strip());
        }
        if (failurePid != null && !failurePid.isBlank()) {
            sql += " AND payload_json->'_handoffRecovery'->>'failurePid'=?";
            args.add(failurePid.strip());
        }
        if (beforeAt != null) {
            sql += " AND (created_at, pid) < (?, ?)";
            args.add(java.sql.Timestamp.from(beforeAt));
            args.add(beforePid);
        }
        sql += " ORDER BY created_at DESC, pid DESC LIMIT 21 OFFSET ?";
        args.add(page * 20);
        var rows = jdbc.query(sql, (rs, n) -> new HistoryItem(rs.getString(1), rs.getString(2), rs.getString(3),
                        rs.getString(4), rs.getTimestamp(5).toInstant().toString()), args.toArray());
        return new HistoryPage(rows.stream().limit(20).toList(), rows.size() > 20);
    }

    /** The queue never returns trigger payloads, serialized principals or raw failure details. */
    @Transactional(readOnly = true)
    public QueuePage list(boolean completed, int page) {
        Long tenant = MetaContext.getCurrentTenantId();
        Long human = MetaContext.getCurrentUserId();
        Long member = MetaContext.getCurrentMemberId();
        if (tenant == null || human == null || member == null || ExecutionPrincipalContext.current().isPresent())
            throw denied();
        if (page < 0 || page > 1000000) throw new IllegalArgumentException("Invalid queue page");
        var rows = jdbc.query("""
                SELECT q.failure_pid, a.name, g.name, q.created_at,
                       a.enabled AND NOT a.deleted_flag, q.recovered_at, q.recovery_log_pid
                FROM ab_employee_handoff_recovery q
                LEFT JOIN ab_automation a ON a.tenant_id=q.tenant_id AND a.pid=q.automation_pid
                LEFT JOIN ab_agent_definition g ON g.tenant_id=q.tenant_id
                     AND g.agent_code=q.original_actor->>'agentCode'
                     AND g.system_user_id::text=q.original_actor->>'actorUserId'
                WHERE q.tenant_id=? AND q.environment_id IS NOT DISTINCT FROM ?
                  AND q.original_actor->'initiator'->>'userId'=?
                  AND q.original_actor->'initiator'->>'memberId'=?
                  AND (q.recovered_at IS NOT NULL)=?
                ORDER BY q.recovered_at DESC, q.created_at DESC, q.failure_pid DESC
                LIMIT 21 OFFSET ?
                """, (rs, n) -> new QueueItem(rs.getString(1), rs.getString(2), rs.getString(3),
                        rs.getTimestamp(4).toInstant().toString(), rs.getBoolean(5),
                        rs.getTimestamp(6) == null ? null : rs.getTimestamp(6).toInstant().toString(),
                        rs.getString(7)), tenant, MetaContext.getCurrentEnvironmentId(),
                human.toString(), member.toString(), completed, page * 20);
        return new QueuePage(rows.stream().limit(20).toList(), rows.size() > 20);
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Cannot persist recovery identity", e);
        }
    }

    private String snapshot(Automation rule) {
        return encode(java.util.Arrays.asList(rule.getModelCode(), rule.getTriggerType(), rule.getTriggerConfig(),
                rule.getTriggerCondition(), rule.getActions(), rule.getFlowConfig(), rule.getCreatedBy()));
    }

    @Override
    public void record(Automation rule, AutomationLog failed) {
        var actor = ExecutionPrincipalContext.requireCurrent();
        if (!actor.digitalEmployee() || !EmployeeAuditScope.handoff(rule)
                || !EmployeeAuditScope.verify(rule, failed.getTriggerRecordPid())
                || !"failed".equals(failed.getStatus())) throw denied();
        jdbc.update("""
                INSERT INTO ab_employee_handoff_recovery
                (tenant_id, failure_pid, automation_pid, record_pid, environment_id, original_actor, rule_snapshot)
                VALUES (?, ?, ?, ?, ?, ?::jsonb, ?::jsonb)
                ON CONFLICT (tenant_id, automation_pid, record_pid) DO NOTHING
                """, actor.tenantId(), failed.getPid(), rule.getPid(), failed.getTriggerRecordPid(),
                MetaContext.getCurrentEnvironmentId(), encode(actor), snapshot(rule));
    }

    private record Ticket(String rule, String record, String actor, String snapshot, String completed) {}

    @Transactional(propagation = Propagation.REQUIRES_NEW, isolation = Isolation.REPEATABLE_READ)
    public String replay(String failurePid) {
        Long tenant = MetaContext.getCurrentTenantId();
        Long human = MetaContext.getCurrentUserId();
        Long member = MetaContext.getCurrentMemberId();
        if (tenant == null || human == null || member == null || ExecutionPrincipalContext.current().isPresent())
            throw denied();
        var tickets = jdbc.query("""
                SELECT automation_pid, record_pid, original_actor, rule_snapshot, recovery_log_pid
                FROM ab_employee_handoff_recovery
                WHERE tenant_id=? AND failure_pid=? AND environment_id IS NOT DISTINCT FROM ?
                FOR UPDATE NOWAIT
                """, (rs, n) -> new Ticket(rs.getString(1), rs.getString(2), rs.getString(3),
                rs.getString(4), rs.getString(5)), tenant, failurePid, MetaContext.getCurrentEnvironmentId());
        if (tickets.size() != 1) throw denied();
        var ticket = tickets.get(0);
        ExecutionPrincipal original;
        var rule = rules.findByPid(ticket.rule());
        if (rule == null || !tenant.equals(rule.getTenantId()) || !EmployeeAuditScope.handoff(rule)) throw denied();
        try {
            original = json.readValue(ticket.actor(), ExecutionPrincipal.class);
            if (!json.readTree(snapshot(rule)).equals(json.readTree(ticket.snapshot()))) throw denied();
        } catch (JsonProcessingException e) {
            throw denied();
        }
        if (!original.digitalEmployee() || original.tenantId() != tenant
                || !human.equals(original.initiator().userId()) || !member.equals(original.initiator().memberId()))
            throw denied();
        var failed = logs.findByPid(failurePid);
        if (failed == null || !"failed".equals(failed.getStatus()) || !tenant.equals(failed.getTenantId())
                || !ticket.record().equals(failed.getTriggerRecordPid())
                || !ticket.rule().equals(failed.getAutomationId())) throw denied();
        String environment = String.valueOf(MetaContext.getCurrentEnvironmentId());
        return ExecutionPrincipalContext.callAs(original, () -> {
            var actor = authority.verified(tenant, original.actorUserId()).orElseThrow(EmployeeHandoffRecovery::denied);
            String logPid = ticket.completed() == null ? UniqueIdGenerator.generate() : ticket.completed();
            EmployeeAuditScope.run(authority, actor, rule.getModelCode(), ticket.record(),
                    new EmployeeAuditScope.Recovery(failurePid, logPid, human.toString(), member.toString(), environment), () -> {
                EmployeeAuditScope.verify(rule, ticket.record());
                if (ticket.completed() != null) return;
                var log = new AutomationLog();
                log.setPid(logPid);
                log.setTenantId(tenant);
                log.setAutomationId(ticket.rule());
                log.setTriggerRecordPid(ticket.record());
                log.setTriggerType(rule.getTriggerType());
                log.setTriggerPayload(failed.getTriggerPayload());
                log.setCreatedAt(Instant.now());
                log.setStartedAt(log.getCreatedAt());
                log.setStatus("running");
                if (logs.insertLog(log) != 1) throw denied();
                var results = workflow.getObject().replayEmployeeHandoff(rule, ticket.record(),
                        log.getTriggerPayload(), log.getId());
                if (results.size() != 2 || !"add_comment".equals(results.get(0).getActionType())
                        || !"write_audit".equals(results.get(1).getActionType())
                        || results.stream().anyMatch(r -> !"success".equals(r.getStatus()))) throw denied();
                log.setActionResults(results);
                log.setStatus("success");
                log.setCompletedAt(Instant.now());
                if (logs.updateStatus(log) != 1 || jdbc.update("""
                        UPDATE ab_employee_handoff_recovery SET recovered_by=?, recovered_at=now(), recovery_log_pid=?
                        WHERE tenant_id=? AND failure_pid=? AND recovery_log_pid IS NULL
                        """, human, logPid, tenant, failurePid) != 1) throw denied();
            });
            return logPid;
        });
    }

    private static AccessDeniedException denied() {
        return new AccessDeniedException("Employee handoff is not eligible for recovery");
    }
}

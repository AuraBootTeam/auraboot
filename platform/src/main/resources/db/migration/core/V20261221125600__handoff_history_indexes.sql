-- Keep unrelated business audits out of the handoff indexes.
-- Equality by tenant and original member precedes the stable timestamp/PID order.

CREATE INDEX idx_handoff_history_scope
    ON ab_drt_action_audit (
        tenant_id, (payload_json->'_handoffRecovery'->>'initiator'),
        (payload_json->'_handoffRecovery'->>'member'),
        (payload_json->'_handoffRecovery'->>'environment'),
        created_at DESC, pid DESC
    )
    WHERE action_type='write_audit' AND payload_json->'_handoffRecovery' IS NOT NULL;

CREATE INDEX idx_handoff_history_task
    ON ab_drt_action_audit (
        tenant_id, (payload_json->'_handoffRecovery'->>'initiator'),
        (payload_json->'_handoffRecovery'->>'member'),
        (payload_json->'_handoffRecovery'->>'environment'),
        (payload_json->>'recordPid'), created_at DESC, pid DESC
    )
    WHERE action_type='write_audit' AND payload_json->'_handoffRecovery' IS NOT NULL;

CREATE INDEX idx_handoff_history_failure
    ON ab_drt_action_audit (
        tenant_id, (payload_json->'_handoffRecovery'->>'initiator'),
        (payload_json->'_handoffRecovery'->>'member'),
        (payload_json->'_handoffRecovery'->>'environment'),
        (payload_json->'_handoffRecovery'->>'failurePid'), created_at DESC, pid DESC
    )
    WHERE action_type='write_audit' AND payload_json->'_handoffRecovery' IS NOT NULL;

-- One durable recovery right per originating employee handoff, never supplied by a client.
CREATE TABLE ab_employee_handoff_recovery (
    tenant_id bigint NOT NULL,
    failure_pid varchar(64) NOT NULL,
    automation_pid varchar(64) NOT NULL,
    record_pid varchar(64) NOT NULL,
    environment_id bigint,
    original_actor jsonb NOT NULL,
    rule_snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    recovered_at timestamptz,
    recovered_by bigint,
    recovery_log_pid varchar(64),
    PRIMARY KEY (tenant_id, failure_pid),
    UNIQUE (tenant_id, automation_pid, record_pid),
    CHECK ((recovered_at IS NULL AND recovered_by IS NULL AND recovery_log_pid IS NULL)
        OR (recovered_at IS NOT NULL AND recovered_by IS NOT NULL AND recovery_log_pid IS NOT NULL))
);

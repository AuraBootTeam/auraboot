-- A watch is read-only. A work item owns one immutable selection and its reviewed action ledger.
CREATE TABLE ab_agent_analysis_monitor (
    pid varchar(32) PRIMARY KEY,
    tenant_id bigint NOT NULL,
    user_id bigint NOT NULL,
    member_id bigint NOT NULL,
    env_id bigint,
    role_ids jsonb NOT NULL,
    kind varchar(12) NOT NULL CHECK (kind IN ('watch','work')),
    parent_pid varchar(32) REFERENCES ab_agent_analysis_monitor(pid),
    scope_key varchar(64),
    source jsonb NOT NULL,
    cases jsonb NOT NULL DEFAULT '[]',
    state varchar(16) NOT NULL,
    cadence integer NOT NULL,
    remaining integer NOT NULL CHECK (remaining >= 0),
    revision integer NOT NULL DEFAULT 0,
    due_at timestamptz,
    checked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX ab_analysis_monitor_scope ON ab_agent_analysis_monitor
 (tenant_id, member_id, coalesce(env_id,0), scope_key) WHERE kind='watch' AND state IN ('active','paused','blocked');
CREATE INDEX ab_analysis_monitor_owner ON ab_agent_analysis_monitor (tenant_id, member_id, created_at DESC);
CREATE INDEX ab_analysis_monitor_due ON ab_agent_analysis_monitor (due_at, pid) WHERE due_at IS NOT NULL;

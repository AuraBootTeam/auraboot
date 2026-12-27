-- Confirmed, owner-scoped actions. The row lock serializes pause/cancel/retry and one command at a time.
CREATE TABLE ab_agent_analysis_action (
    pid VARCHAR(32) PRIMARY KEY,
    tenant_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    member_id BIGINT NOT NULL,
    analysis_id VARCHAR(32) NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    state VARCHAR(20) NOT NULL,
    detail JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (tenant_id, user_id, member_id, analysis_id)
);

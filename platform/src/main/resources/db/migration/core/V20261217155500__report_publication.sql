-- Append-only, environment-local publication log. The highest generation is authoritative.
CREATE TABLE ab_report_publication (
    tenant_id bigint NOT NULL, env_id bigint NOT NULL, report_pid varchar(26) NOT NULL,
    generation integer NOT NULL CHECK (generation > 0),
    action varchar(12) NOT NULL CHECK (action IN ('PUBLISH','ROLLBACK','WITHDRAW')),
    revision integer NOT NULL, restored_from integer, actor_id bigint NOT NULL,
    title text NOT NULL, audience bigint, dsl jsonb NOT NULL,
    digest varchar(64) NOT NULL, source_stamp varchar(64) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id,env_id,report_pid,generation),
    CHECK ((action='ROLLBACK') = (restored_from IS NOT NULL)),
    CHECK (restored_from IS NULL OR restored_from BETWEEN 1 AND generation-1)
);

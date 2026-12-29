-- Published revisions are immutable. Restoring an older revision creates a new one.
CREATE TABLE ab_rag_vocabulary (
    tenant_id bigint NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    entries jsonb NOT NULL CHECK (jsonb_typeof(entries) = 'object'),
    created_by bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, revision)
);

CREATE TABLE ab_rag_evaluation (
    tenant_id bigint NOT NULL,
    kb_pid varchar(64) NOT NULL,
    run_pid uuid NOT NULL,
    created_by bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    report jsonb NOT NULL,
    PRIMARY KEY (tenant_id, kb_pid, run_pid)
);
CREATE INDEX ix_rag_evaluation_recent ON ab_rag_evaluation(tenant_id, kb_pid, created_at DESC);

-- Original bytes and the approved import projection are append-only.
CREATE TABLE ab_report_workbook_archive (
    archive_id uuid PRIMARY KEY,
    tenant_id bigint NOT NULL,
    env_id bigint NOT NULL,
    member_id bigint NOT NULL,
    digest varchar(64) NOT NULL,
    structure varchar(64) NOT NULL,
    original bytea NOT NULL CHECK (octet_length(original) BETWEEN 1 AND 8388608),
    proof jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_report_workbook_mapping ON ab_report_workbook_archive
    (tenant_id, env_id, member_id, structure, created_at DESC, archive_id DESC);

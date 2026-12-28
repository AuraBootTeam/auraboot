ALTER TABLE ab_report_job ADD COLUMN opened_at timestamptz, ADD COLUMN observation text;
ALTER TABLE ab_report_subscription ADD COLUMN keep_files integer CHECK (keep_files IN (1,3));

CREATE TABLE ab_report_annotation (
 tenant_id bigint NOT NULL, env_id bigint NOT NULL, report_pid text NOT NULL,
 revision integer NOT NULL, publication integer NOT NULL, id uuid NOT NULL,
 member_id bigint NOT NULL, page integer NOT NULL CHECK(page>0),
 kind text NOT NULL CHECK(kind IN ('NOTE','CONCLUSION')), content text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,id)
);
CREATE INDEX idx_report_annotation_thread ON ab_report_annotation
 (tenant_id, env_id, report_pid, publication, revision, created_at DESC);

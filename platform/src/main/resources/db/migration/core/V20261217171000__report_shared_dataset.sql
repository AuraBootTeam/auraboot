-- Environment-scoped append-only dataset revisions. No business rows are stored.
CREATE TABLE ab_report_dataset_revision (
 tenant_id bigint NOT NULL, env_id bigint NOT NULL, code varchar(64) NOT NULL,
 revision integer NOT NULL CHECK (revision > 0),
 action varchar(12) NOT NULL CHECK (action IN ('DRAFT','PUBLISH','ROLLBACK','WITHDRAW')),
 title varchar(128) NOT NULL, definition jsonb NOT NULL, author bigint NOT NULL,
 restored_from integer, source_stamp varchar(64), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,env_id,code,revision),
 CHECK ((action='ROLLBACK')=(restored_from IS NOT NULL)),
 CHECK (restored_from IS NULL OR restored_from BETWEEN 1 AND revision-1)
);

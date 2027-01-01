-- Quiesce legacy queue consumers and cleanup before migrating. A previous command
-- execution may have committed independent steps without leaving a queue marker.
ALTER TABLE ab_async_task ADD COLUMN checkpoint_at timestamptz;
UPDATE ab_async_task SET checkpoint_at=clock_timestamp()
 WHERE task_type='command-handler' AND (started_at IS NOT NULL OR retry_count>0 OR status<>'pending');

CREATE INDEX idx_async_task_parent ON ab_async_task
 (tenant_id, (input_params->'checkpointParent'->>'taskCode'))
 WHERE task_type='command-handler';

-- A compact terminal fence, deliberately independent of the live queue row.
-- Never retain the input, result, token or original error in the archive.
CREATE TABLE ab_async_task_archive (
    tenant_id bigint NOT NULL,
    task_id bigint NOT NULL,
    task_code varchar(100) NOT NULL,
    task_type varchar(100) NOT NULL,
    created_by bigint NOT NULL,
    parent_code varchar(100),
    input_digest varchar(64) NOT NULL CHECK (input_digest ~ '^[a-f0-9]{64}$'),
    result_digest varchar(64) NOT NULL CHECK (result_digest ~ '^[a-f0-9]{64}$'),
    proof_digest varchar(64) NOT NULL CHECK (proof_digest ~ '^[a-f0-9]{64}$'),
    completed_at timestamptz NOT NULL,
    retain_until timestamptz NOT NULL,
    archived_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id,task_code),
    UNIQUE (tenant_id,task_id),
    CHECK (completed_at<=retain_until AND retain_until<=archived_at)
);

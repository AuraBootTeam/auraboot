-- Durable ownership before external storage I/O. No FK may wait for the producing transaction.
CREATE TABLE ab_installed_original_compensation (
    file_pid VARCHAR(26) PRIMARY KEY CHECK (file_pid ~ '^[0-7][0-9A-HJKMNP-TV-Z]{25}$'),
    tenant_id BIGINT NOT NULL CHECK (tenant_id > 0),
    installation_pid VARCHAR(100) NOT NULL,
    root_model VARCHAR(100) NOT NULL,
    root_pid VARCHAR(100) NOT NULL,
    contract_id VARCHAR(110) NOT NULL,
    output_key VARCHAR(64) NOT NULL,
    owner_xid XID8 NOT NULL,
    cluster_id VARCHAR(20) NOT NULL CHECK (cluster_id ~ '^[1-9][0-9]{0,19}$'),
    database_oid OID NOT NULL,
    storage_type VARCHAR(24) NOT NULL,
    storage_namespace CHAR(64) NOT NULL CHECK (storage_namespace ~ '^[a-f0-9]{64}$'),
    storage_key VARCHAR(64) NOT NULL CHECK (storage_key = 'installed-original-' || file_pid),
    expected_sha256 VARCHAR(71) NOT NULL CHECK (expected_sha256 ~ '^sha256:[a-f0-9]{64}$'),
    expected_size BIGINT NOT NULL CHECK (expected_size BETWEEN 1 AND 1073741824),
    relation_model VARCHAR(100),
    relation_record VARCHAR(100),
    relation_field VARCHAR(100),
    state VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','retained','reclaimed','review')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_result VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (storage_namespace, storage_key),
    CHECK ((relation_model IS NULL AND relation_record IS NULL AND relation_field IS NULL)
        OR (relation_model IS NOT NULL AND relation_record IS NOT NULL AND relation_field IS NOT NULL))
);
CREATE INDEX idx_installed_original_pending ON ab_installed_original_compensation (file_pid)
    WHERE state = 'pending';

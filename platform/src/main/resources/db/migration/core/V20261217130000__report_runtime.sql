-- Immutable run checkpoints and output jobs. Encrypted payloads live in TOAST, not the queue index.
CREATE TABLE ab_report_run (
    tenant_id bigint NOT NULL, member_id bigint NOT NULL, user_id bigint NOT NULL,
    env_id bigint NOT NULL, id uuid NOT NULL, report_pid varchar(26) NOT NULL,
    revision integer NOT NULL, request_key varchar(128) NOT NULL, fingerprint varchar(64) NOT NULL,
    scope_hash varchar(64) NOT NULL, request_body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
    sealed_at timestamptz, digest varchar(64), checkpoint text, pages integer,
    revoked boolean NOT NULL DEFAULT false,
    PRIMARY KEY(tenant_id,id),
    UNIQUE(tenant_id,member_id,user_id,env_id,request_key)
);
CREATE INDEX ix_report_run_owner ON ab_report_run(tenant_id,member_id,report_pid,created_at DESC);
CREATE INDEX ix_report_run_expiry ON ab_report_run(expires_at);

CREATE TABLE ab_report_subscription (
    tenant_id bigint NOT NULL, member_id bigint NOT NULL, user_id bigint NOT NULL,
    env_id bigint NOT NULL, id uuid NOT NULL, report_pid varchar(26) NOT NULL,
    request_key varchar(128) NOT NULL, fingerprint varchar(64) NOT NULL,
    revision integer NOT NULL, scope_hash varchar(64) NOT NULL, request_body text NOT NULL,
    format varchar(4) NOT NULL CHECK (format IN ('pdf','xlsx')),
    zone_id varchar(80) NOT NULL, cron varchar(100), next_at timestamptz,
    paused boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(tenant_id,id),
    UNIQUE(tenant_id,member_id,user_id,env_id,request_key)
);
CREATE INDEX ix_report_subscription_due ON ab_report_subscription(next_at) WHERE NOT paused;

CREATE TABLE ab_report_job (
    tenant_id bigint NOT NULL, id uuid NOT NULL, run_id uuid NOT NULL,
    subscription_id uuid, scheduled_at timestamptz, delivered_at timestamptz,
    format varchar(4) NOT NULL CHECK (format IN ('pdf','xlsx','view')),
    state varchar(16) NOT NULL DEFAULT 'QUEUED' CHECK (state IN
        ('QUEUED','RUNNING','WAIT_RETRY','SUCCEEDED','FAILED','CANCELLED')),
    request_key varchar(128) NOT NULL, fence integer NOT NULL DEFAULT 0,
    lease_until timestamptz, ready_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
    stage varchar(32) NOT NULL DEFAULT 'QUEUE', failure varchar(48),
    artifact text, checksum varchar(64), byte_count bigint,
    PRIMARY KEY(tenant_id,id),
    FOREIGN KEY(tenant_id,run_id) REFERENCES ab_report_run(tenant_id,id) ON DELETE CASCADE,
    FOREIGN KEY(tenant_id,subscription_id) REFERENCES ab_report_subscription(tenant_id,id),
    UNIQUE(tenant_id,run_id,request_key),
    UNIQUE(tenant_id,subscription_id,scheduled_at)
);
CREATE INDEX ix_report_job_ready ON ab_report_job(ready_at,lease_until) WHERE state IN ('QUEUED','WAIT_RETRY','RUNNING');
CREATE TABLE ab_report_attempt (
    tenant_id bigint NOT NULL, job_id uuid NOT NULL, fence integer NOT NULL, worker uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz, outcome varchar(48),
    PRIMARY KEY(tenant_id,job_id,fence),
    FOREIGN KEY(tenant_id,job_id) REFERENCES ab_report_job(tenant_id,id) ON DELETE CASCADE
);

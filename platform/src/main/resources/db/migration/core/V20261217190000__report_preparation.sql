-- Immutable, content-addressed exchange. Payloads and checkpoints are application encrypted.
CREATE TABLE ab_report_exchange (
 tenant_id bigint NOT NULL, env_id bigint NOT NULL, owner_id bigint NOT NULL,
 id uuid NOT NULL, digest varchar(64) NOT NULL, payload text, checkpoint text,
 state varchar(12) NOT NULL CHECK(state IN ('READY','RUNNING','DONE','FAILED')),
 attempt integer NOT NULL DEFAULT 0, worker uuid, lease_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 error_code varchar(96), error_status integer,
 PRIMARY KEY (tenant_id,id), UNIQUE(tenant_id,env_id,owner_id,digest),
 CHECK ((state='DONE')=(checkpoint IS NOT NULL))
);
CREATE INDEX ab_exchange_due ON ab_report_exchange(state,lease_until,created_at)
 WHERE state IN ('READY','RUNNING');
CREATE INDEX ab_exchange_expiry ON ab_report_exchange(expires_at);

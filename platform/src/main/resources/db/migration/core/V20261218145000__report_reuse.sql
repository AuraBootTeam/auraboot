CREATE TABLE ab_report_reuse (
 tenant_id bigint NOT NULL, env_id bigint NOT NULL, user_id bigint NOT NULL, member_id bigint NOT NULL,
 request_key varchar(128) NOT NULL, run_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,env_id,user_id,member_id,request_key),
 FOREIGN KEY (tenant_id,run_id) REFERENCES ab_report_run(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX ab_report_reuse_lookup ON ab_report_reuse(tenant_id,run_id);
CREATE INDEX ab_report_warm ON ab_report_run(tenant_id,env_id,member_id,report_pid,fingerprint,sealed_at DESC) WHERE NOT revoked AND sealed_at IS NOT NULL;

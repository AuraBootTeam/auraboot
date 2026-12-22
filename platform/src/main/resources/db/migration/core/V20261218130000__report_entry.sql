-- No implicit grants to readers or designers. Model and field permissions still apply.
INSERT INTO ab_permission(pid,tenant_id,code,name,description,resource_type,resource_code,action,source,source_ref,status,deleted_flag,created_at,updated_at)
SELECT 'rf'||op.suffix||src.id,src.tenant_id,'report.fill.'||op.action,
 'Report entry '||op.action,'Report entry '||op.action,'function','report:fill',op.action,'system','report','active',false,now(),now()
FROM ab_permission src CROSS JOIN (VALUES ('s','submit'),('r','review')) op(suffix,action)
WHERE src.code='report.definition.view' AND NOT src.deleted_flag AND NOT EXISTS(
 SELECT 1 FROM ab_permission p WHERE p.tenant_id=src.tenant_id AND p.code='report.fill.'||op.action);

CREATE TABLE ab_report_period (
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,report_pid varchar(26) NOT NULL,
 period varchar(7) NOT NULL, locked boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,env_id,report_pid,period)
);
CREATE TABLE ab_report_entry (
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,report_pid varchar(26) NOT NULL,
 generation integer NOT NULL,period varchar(7) NOT NULL,owner_id bigint NOT NULL,
 id uuid NOT NULL, revision integer NOT NULL,state varchar(12) NOT NULL,
 body text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,env_id,report_pid,generation,period,owner_id),
 UNIQUE(tenant_id,id),FOREIGN KEY(tenant_id,env_id,report_pid,generation)
 REFERENCES ab_report_publication(tenant_id,env_id,report_pid,generation),
 FOREIGN KEY(tenant_id,env_id,report_pid,period)
 REFERENCES ab_report_period(tenant_id,env_id,report_pid,period)
);
CREATE TABLE ab_report_entry_event(
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,report_pid varchar(26) NOT NULL,
 generation integer NOT NULL,period varchar(7) NOT NULL,actor_id bigint NOT NULL,
 request_id uuid NOT NULL, snapshot text, fingerprint varchar(64) NOT NULL, entry_id uuid,
 revision integer NOT NULL,action varchar(16) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,request_id)
);
CREATE INDEX ab_report_entry_events ON ab_report_entry_event(tenant_id,env_id,report_pid,generation,period,created_at);

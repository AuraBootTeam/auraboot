CREATE TABLE ab_report_directory (
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,report_pid varchar(26) NOT NULL,
 folder varchar(250) NOT NULL,revision integer NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id, env_id, report_pid)
);
CREATE TABLE ab_report_folder (
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,folder varchar(250) NOT NULL,
 kind varchar(16) NOT NULL CHECK(kind IN ('all','role','user','department')),
 subject varchar(100) NOT NULL, allow_export boolean NOT NULL, allow_entry boolean NOT NULL,
 allow_schedule boolean NOT NULL, revision integer NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id,env_id,folder)
);
CREATE TABLE ab_report_personal (
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,member_id bigint NOT NULL,report_pid varchar(26) NOT NULL,
 favorite boolean NOT NULL DEFAULT false,last_seen timestamptz,opens bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id, env_id, member_id, report_pid)
);
CREATE INDEX ab_report_personal_visits ON ab_report_personal(tenant_id,env_id,report_pid);
CREATE TABLE ab_report_directory_event (
 tenant_id bigint NOT NULL,env_id bigint NOT NULL,member_id bigint NOT NULL,
 action varchar(16) NOT NULL,report_pid varchar(26),folder varchar(250),detail jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ab_report_directory_audit ON ab_report_directory_event(tenant_id,env_id,created_at DESC);

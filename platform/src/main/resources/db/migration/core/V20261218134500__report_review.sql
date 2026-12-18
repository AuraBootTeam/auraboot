CREATE TABLE ab_report_review (
 id uuid PRIMARY KEY, tenant_id bigint NOT NULL, env_id bigint NOT NULL,
 report_pid varchar(26) NOT NULL, expected integer NOT NULL, revision integer NOT NULL,
 restore integer, audience varchar(128) NOT NULL,
 digest varchar(64) NOT NULL, source_stamp varchar(64) NOT NULL,
 proposer bigint NOT NULL, reviewer bigint, state varchar(16) NOT NULL
 CHECK (state IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
 note varchar(300) NOT NULL, decision varchar(300),
 created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
 origin uuid
);
CREATE UNIQUE INDEX ab_report_review_open ON ab_report_review(tenant_id,env_id,report_pid) WHERE state='PENDING';
CREATE INDEX ab_report_review_history ON ab_report_review(tenant_id,env_id,report_pid,created_at DESC);
CREATE TABLE ab_report_promotion (
 id uuid PRIMARY KEY,tenant_id bigint NOT NULL,env_id bigint NOT NULL,
 report_pid varchar(26) NOT NULL,generation integer NOT NULL,
 issuer bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 consumed_at timestamptz, destination bigint
);

ALTER TABLE ab_report_subscription
 ADD COLUMN channel varchar(10) NOT NULL DEFAULT 'INBOX' CHECK(channel IN ('INBOX','EMAIL','WECOM')),
 ADD COLUMN department varchar(26);
CREATE TABLE ab_report_dispatch (
 tenant_id bigint NOT NULL, job_id uuid NOT NULL, channel varchar(10) NOT NULL,
 state varchar(12) NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','SENDING','ACCEPTED','RETRY','DENIED','FAILED')),
 attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz,
 PRIMARY KEY(tenant_id,job_id),
 FOREIGN KEY(tenant_id,job_id) REFERENCES ab_report_job(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX ab_report_dispatch_ready ON ab_report_dispatch(next_at) WHERE state IN ('QUEUED','SENDING','RETRY');

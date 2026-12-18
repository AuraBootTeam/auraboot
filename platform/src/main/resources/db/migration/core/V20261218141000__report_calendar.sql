ALTER TABLE ab_report_subscription
 ADD COLUMN weekdays_only boolean NOT NULL DEFAULT false,
 ADD COLUMN holidays jsonb NOT NULL DEFAULT '[]'::jsonb,
 ADD COLUMN upstream uuid,
 ADD COLUMN catch_up boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT ab_report_upstream_other CHECK (upstream IS DISTINCT FROM id);

CREATE INDEX ab_report_dependencies ON ab_report_subscription(tenant_id,upstream) WHERE upstream IS NOT NULL;
CREATE INDEX ab_report_delivery ON ab_report_job(tenant_id,subscription_id,scheduled_at DESC) WHERE subscription_id IS NOT NULL;

-- Bounded fan-in. Only older subscriptions can be selected at creation.
ALTER TABLE ab_report_subscription
 DROP CONSTRAINT ab_report_upstream_other,
 ALTER COLUMN upstream TYPE uuid[] USING CASE WHEN upstream IS NULL THEN ARRAY[]::uuid[] ELSE ARRAY[upstream] END;
ALTER TABLE ab_report_subscription RENAME COLUMN upstream TO upstream_ids;
ALTER TABLE ab_report_subscription
 ALTER COLUMN upstream_ids SET DEFAULT ARRAY[]::uuid[],
 ALTER COLUMN upstream_ids SET NOT NULL,
 ADD CONSTRAINT ab_report_upstreams_valid CHECK (
 cardinality(upstream_ids)<=8 AND array_position(upstream_ids,NULL) IS NULL AND NOT (id=ANY(upstream_ids)));
DROP INDEX ab_report_dependencies;
CREATE INDEX ab_report_dependencies ON ab_report_subscription USING gin(upstream_ids) WHERE cardinality(upstream_ids)>0;

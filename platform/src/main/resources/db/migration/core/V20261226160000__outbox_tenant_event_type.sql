-- Receipt projections select a few event types across all delivery states.
-- Poll and retry indexes intentionally exclude most of these rows.
CREATE INDEX idx_outbox_tenant_event_type ON ab_outbox (tenant_id, event_type);

-- Keep completed first-attempt deliveries out of the warehouse exception scan.
CREATE INDEX idx_outbox_return_delivery ON ab_outbox (tenant_id, (payload->>'warehouseId'), id)
    WHERE event_source = 'inventory' AND event_type = 'inventory.production_material.returned.v1'
      AND (status = 'failed' OR replay_count > 0);

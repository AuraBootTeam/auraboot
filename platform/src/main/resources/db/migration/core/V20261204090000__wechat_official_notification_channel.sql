ALTER TABLE ab_notification_send_log DROP CONSTRAINT ck_notification_durable_shape;
ALTER TABLE ab_notification_send_log ADD CONSTRAINT ck_notification_durable_shape CHECK (
    delivery_key IS NULL OR (
        tenant_id > 0 AND channel IN ('wechat_subscription', 'wechat_official') AND delivery_key <> ''
        AND request_hash IS NOT NULL AND request_hash ~ '^[a-f0-9]{64}$'
        AND configuration_hash IS NOT NULL AND configuration_hash ~ '^[a-f0-9]{64}$'
        AND resolution_reference IS NOT NULL AND resolution_reference <> ''
        AND request_snapshot IS NOT NULL AND jsonb_typeof(request_snapshot) = 'object'
        AND status IN ('pending','attempting','accepted','rejected','unknown','not_attempted')
        AND ((status = 'pending' AND attempt_fence IS NULL AND attempt_started_at IS NULL)
          OR (status <> 'pending' AND attempt_fence IS NOT NULL AND attempt_started_at IS NOT NULL))
    )
);

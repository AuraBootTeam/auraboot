-- A credential change code belongs to the exact administrative operation.
ALTER TABLE ab_verification_code ADD COLUMN consumer_key VARCHAR(128);

CREATE INDEX idx_verification_code_consumer
    ON ab_verification_code (target, type, consumer_key, id DESC)
    WHERE verified = FALSE;

-- Prevent the same number from becoming two verified login credentials.
CREATE UNIQUE INDEX idx_ab_user_verified_mobile_unique
    ON ab_user (mobile)
    WHERE deleted_flag = FALSE AND phone_verified = TRUE AND mobile IS NOT NULL;

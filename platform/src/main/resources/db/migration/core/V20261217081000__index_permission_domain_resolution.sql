-- Domain grants are a subset of resolvable permissions. Use the same
-- tenant, case-folding and soft-delete predicates as the authorization query.
CREATE INDEX IF NOT EXISTS idx_permission_domain_tenant_code
    ON ab_permission (tenant_id, lower(code))
    WHERE (deleted_flag = false OR deleted_flag IS NULL)
      AND jsonb_exists(extension, 'domainModels');

CREATE STATISTICS IF NOT EXISTS stats_permission_domain_presence
    ON (jsonb_exists(extension, 'domainModels')) FROM ab_permission;

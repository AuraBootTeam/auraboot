INSERT INTO ab_permission
    (pid, tenant_id, code, name, description, resource_type, resource_code, action, source, source_ref)
SELECT 'rad' || src.id, src.tenant_id, 'report.analysis.draft',
       'Report personal drafting', 'Save private report drafts and request publication',
       'function', 'report:analysis', 'draft', 'system', 'report'
FROM ab_permission src
WHERE src.code = 'report.definition.manage' AND NOT src.deleted_flag
  AND NOT EXISTS (
      SELECT 1 FROM ab_permission p
      WHERE p.tenant_id = src.tenant_id AND p.code = 'report.analysis.draft'
  );

-- The encrypted payload holds an exploration definition only. No preview data or grants.
CREATE TABLE ab_report_analysis_draft (
    tenant_id bigint NOT NULL,
    env_id bigint NOT NULL,
    id uuid NOT NULL,
    owner_id bigint NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    status varchar(16) NOT NULL CHECK (status IN ('PRIVATE','PENDING','RETURNED','ACCEPTED')),
    payload text NOT NULL,
    reviewer_id bigint,
    report_pid varchar(26),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, env_id, id)
);
CREATE INDEX ab_report_draft_owner ON ab_report_analysis_draft(tenant_id, env_id, owner_id, updated_at DESC);
CREATE INDEX ab_report_draft_queue ON ab_report_analysis_draft(tenant_id, env_id, updated_at DESC) WHERE status='PENDING';

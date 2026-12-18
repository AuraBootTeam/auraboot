-- Register a separate decision capability without assigning it to all designers.
INSERT INTO ab_permission
    (pid, tenant_id, code, name, description, resource_type, resource_code, action, source, source_ref)
SELECT 'rpr' || src.id, src.tenant_id, 'report.publication.review',
       'Report publication review', 'Approve or reject report publication and rollback requests',
       'function', 'report:publication', 'review', 'system', 'report'
FROM ab_permission src
WHERE src.code = 'report.definition.manage' AND NOT src.deleted_flag
  AND NOT EXISTS (
      SELECT 1 FROM ab_permission p
      WHERE p.tenant_id = src.tenant_id AND p.code = 'report.publication.review'
  );

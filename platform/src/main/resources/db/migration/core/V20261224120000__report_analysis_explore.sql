-- Register a separate exploration capability without assigning it to all designers.
INSERT INTO ab_permission
    (pid, tenant_id, code, name, description, resource_type, resource_code, action, source, source_ref)
SELECT 'rax' || src.id, src.tenant_id, 'report.analysis.explore',
       'Report analysis exploration', 'Explore authorized data and save private plans',
       'function', 'report:analysis', 'explore', 'system', 'report'
FROM ab_permission src
WHERE src.code = 'report.definition.manage' AND NOT src.deleted_flag
  AND NOT EXISTS (
      SELECT 1 FROM ab_permission p
      WHERE p.tenant_id = src.tenant_id AND p.code = 'report.analysis.explore'
  );

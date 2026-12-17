-- Run via psql -v tenant_id=... -f report-contract-inventory.sql against an authorized database.
-- Hash PostgreSQL JSONB text for source comparison only. IR digests use compiler canonicalization.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH reports AS (
    SELECT pid, code, dsl, created_by, version
    FROM ab_report WHERE tenant_id = :'tenant_id'::bigint AND NOT deleted_flag
), pages AS (
    SELECT pid, page_key, env_id, created_by,
           COALESCE(extension::jsonb #> '{extension,reportDsl}', extension::jsonb -> 'reportDsl') AS source
    FROM ab_page_schema WHERE tenant_id = :'tenant_id'::bigint AND NOT deleted_flag
        AND is_current AND kind = 'list' AND profile = 'report'
), consumers AS (
    SELECT 'definition' AS origin, r.pid AS consumer, r.created_by AS owner_id, r.pid AS target,
        r.code, r.dsl AS source, r.version AS revision,
        CASE WHEN r.dsl->>'version' = '2.1.0' AND r.dsl->>'$schema' = 'auraboot://schemas/report/v2.1'
            THEN 'check-bindings' ELSE 'review-migration' END AS disposition
    FROM reports r
    UNION ALL
    SELECT 'page', p.pid, p.created_by, r.pid, p.page_key, p.source, r.version,
        CASE WHEN r.pid IS NULL THEN 'missing-definition'
             WHEN r.pid <> p.pid OR r.code <> p.page_key THEN 'identity-conflict'
             WHEN p.source IS DISTINCT FROM r.dsl THEN 'content-conflict' ELSE 'same-source' END
    FROM pages p LEFT JOIN reports r ON r.pid = p.pid OR r.code = p.page_key
    UNION ALL
    SELECT 'schedule', s.pid, s.created_by, s.report_id, r.code, r.dsl, r.version,
        CASE WHEN r.pid IS NULL THEN 'missing-definition' ELSE 'review-format' END
    FROM ab_report_schedule s LEFT JOIN reports r ON r.pid = s.report_id
    WHERE s.tenant_id = :'tenant_id'::bigint AND NOT s.deleted_flag
    UNION ALL
    SELECT 'subreport', parent.pid, parent.created_by, r.pid, ref->>'reportCode', r.dsl, r.version,
        CASE WHEN r.pid IS NULL THEN 'missing-definition'
             WHEN r.version::text <> (ref->>'revision') THEN 'revision-drift' ELSE 'pinned' END
    FROM reports parent
    CROSS JOIN LATERAL jsonb_path_query(parent.dsl, '$.layout.cells[*].content ? (@.kind == "subreport")') ref
    LEFT JOIN reports r ON r.code = ref->>'reportCode'
)
SELECT :'tenant_id'::bigint AS tenant_id, origin, consumer, owner_id AS owner_candidate,
       target, code, revision, source->>'version' AS dsl_version,
       encode(sha256(convert_to(source::text,'UTF8')), 'hex') AS source_digest, disposition
FROM consumers ORDER BY origin, consumer, target;
COMMIT;

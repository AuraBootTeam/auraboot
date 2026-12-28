-- PostgreSQL, read only. Run with psql -X -v ON_ERROR_STOP=1 -f audit-list-order.sql.
-- Candidate DDL is printed, never executed. Review table scope and write load first.
-- Do not drop existing indexes: other workloads may need them.
WITH candidates AS (
  SELECT c.oid, n.nspname, c.relname, c.reltuples::bigint AS estimated_rows,
         tenant.attnum AS t, updated.attnum AS u, pid.attnum AS p,
         'idx_list_order_' || c.oid AS suggested_name
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute tenant ON tenant.attrelid = c.oid AND tenant.attname = 'tenant_id' AND NOT tenant.attisdropped
  JOIN pg_attribute updated ON updated.attrelid = c.oid AND updated.attname = 'updated_at' AND NOT updated.attisdropped
  JOIN pg_attribute pid ON pid.attrelid = c.oid AND pid.attname = 'pid' AND NOT pid.attisdropped
  WHERE c.relkind = 'r' AND NOT c.relispartition AND n.nspname = current_schema()
    AND left(c.relname, 3) = 'mt_' AND has_table_privilege(c.oid, 'SELECT')
), coverage AS (
  SELECT c.*,
    EXISTS (
      SELECT 1 FROM pg_index i
      JOIN pg_class ix ON ix.oid = i.indexrelid
      JOIN pg_am am ON am.oid = ix.relam AND am.amname = 'btree'
      WHERE i.indrelid = c.oid AND i.indisvalid AND i.indisready AND i.indpred IS NULL
        AND i.indnkeyatts >= 3 AND i.indkey[0] = c.t AND i.indkey[1] = c.u AND i.indkey[2] = c.p
        AND ((i.indoption[1] = 3 AND i.indoption[2] = 0)
          OR (i.indoption[1] = 0 AND i.indoption[2] = 3))
    ) AS covered
  FROM candidates c
)
SELECT nspname, relname, estimated_rows, covered,
  CASE WHEN covered THEN NULL
       WHEN to_regclass(format('%I.%I', nspname, suggested_name)) IS NOT NULL
         THEN 'Review conflicting or invalid index'
       ELSE format('CREATE INDEX CONCURRENTLY %I ON %I.%I (tenant_id, updated_at DESC, pid ASC);',
                   suggested_name, nspname, relname)
  END AS review_only
FROM coverage ORDER BY estimated_rows DESC, relname;

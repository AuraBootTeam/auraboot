-- Read-only psql report. Pass -v list_table=mt_example for a single table.
-- Review the output, then run selected CREATE INDEX statements outside a transaction.
-- Only ordinary tables in the current schema with a unique PID are candidates.
\if :{?list_table}
\else
\set list_table ''
\endif
WITH models AS (
    SELECT t.oid, n.nspname, t.relname, t.reltuples::bigint AS estimated_rows,
           tenant.attnum AS tenant_key, modified.attnum AS time_key, pid.attnum AS pid_key
    FROM pg_class t
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute tenant ON tenant.attrelid = t.oid AND tenant.attname = 'tenant_id'
    JOIN pg_attribute modified ON modified.attrelid = t.oid AND modified.attname = 'updated_at'
    JOIN pg_attribute pid ON pid.attrelid = t.oid AND pid.attname = 'pid' AND pid.attnotnull
    WHERE n.nspname = current_schema() AND t.relkind = 'r' AND NOT t.relispartition
      AND t.relname ~ '^mt_[a-z0-9_]+$' AND (:'list_table' = '' OR t.relname = :'list_table')
      AND EXISTS (
          SELECT FROM pg_index u WHERE u.indrelid = t.oid AND u.indisunique AND u.indisvalid
            AND u.indpred IS NULL AND u.indnkeyatts = 1 AND u.indkey[0] = pid.attnum
      )
), indexes AS (
    SELECT m.*, i.indexrelid, i.indnkeyatts, i.indkey, i.indoption
    FROM models m JOIN pg_index i ON i.indrelid = m.oid
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_am am ON am.oid = idx.relam AND am.amname = 'btree'
    WHERE i.indisvalid AND i.indisready AND i.indpred IS NULL
)
SELECT m.relname, m.estimated_rows,
       (SELECT string_agg(i.indexrelid::regclass::text, ', ' ORDER BY i.indexrelid)
          FROM indexes i WHERE i.oid = m.oid AND i.indnkeyatts = 2
          AND i.indkey[0] = m.tenant_key AND i.indkey[1] = m.tenant_key) AS repeated_tenant_key,
       CASE WHEN NOT EXISTS (
           SELECT FROM indexes i WHERE i.oid = m.oid AND i.indnkeyatts >= 3
             AND i.indkey[0] = m.tenant_key AND i.indkey[1] = m.time_key AND i.indkey[2] = m.pid_key
             AND ((i.indoption[1] = 3 AND i.indoption[2] = 0)
               OR (i.indoption[1] = 0 AND i.indoption[2] = 3))
       ) THEN format('CREATE INDEX CONCURRENTLY ON %I.%I (tenant_id, updated_at DESC, pid ASC);',
                     m.nspname, m.relname) END AS proposed_ddl
FROM models m ORDER BY m.estimated_rows DESC, m.relname;

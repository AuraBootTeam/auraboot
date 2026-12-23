-- Early dynamic model DDL emitted both inline UNIQUE and a tenant key.
-- Remove only redundant, automatically named constraints with a valid replacement.
DO $$
DECLARE
    legacy record;
BEGIN
    FOR legacy IN
        SELECT n.nspname, t.relname, c.conname, a.attname, tenant.attnotnull
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = c.conkey[1]
        JOIN pg_attribute tenant ON tenant.attrelid = t.oid AND tenant.attname = 'tenant_id'
        JOIN pg_index i ON i.indrelid = t.oid
        JOIN pg_class idx ON idx.oid = i.indexrelid
        WHERE n.nspname = current_schema() AND left(t.relname, 3) = 'mt_'
          AND c.contype = 'u' AND cardinality(c.conkey) = 1
          AND a.attname NOT IN ('pid', 'id', 'tenant_id')
          AND c.conname = t.relname || '_' || a.attname || '_key'
          AND idx.relname = ('idx_' || t.relname || '_' || a.attname || '_tenant_unique')::name
          AND i.indisunique AND i.indisvalid AND i.indisready AND i.indimmediate
          AND i.indpred IS NULL AND i.indnkeyatts = 2
          AND i.indkey[0] = tenant.attnum AND i.indkey[1] = a.attnum
          AND NOT EXISTS (SELECT 1 FROM pg_constraint fk WHERE fk.contype = 'f' AND fk.conindid = c.conindid)
        ORDER BY t.relname, c.conname
    LOOP
        -- Some older model definitions bind tenant_id as nullable. Retain
        -- uniqueness for unassigned rows as well as for each business tenant.
        IF NOT legacy.attnotnull THEN
            EXECUTE format('CREATE UNIQUE INDEX %I ON %I.%I (%I) WHERE tenant_id IS NULL',
                'uq_unassigned_' || md5(legacy.relname || '.' || legacy.attname),
                legacy.nspname, legacy.relname, legacy.attname);
        END IF;
        EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', legacy.nspname, legacy.relname, legacy.conname);
    END LOOP;
END $$;

-- Run with psql -X -v ON_ERROR_STOP=1. Only temporary objects are changed.
BEGIN;
CREATE TEMP TABLE mt_item (
    pid text UNIQUE, tenant_id bigint, code text UNIQUE, other text UNIQUE,
    custom text CONSTRAINT keep_global UNIQUE
);
SET LOCAL search_path = pg_temp;
CREATE UNIQUE INDEX idx_mt_item_code_tenant_unique ON mt_item (tenant_id, code);
CREATE UNIQUE INDEX idx_mt_item_other_tenant_unique ON mt_item (tenant_id, other) WHERE other IS NOT NULL;
CREATE UNIQUE INDEX idx_mt_item_custom_tenant_unique ON mt_item (tenant_id, custom);
INSERT INTO mt_item VALUES ('p1',1,'S','O','C'), ('p2',NULL,'S2',NULL,NULL);
\ir ../../platform/src/main/resources/db/migration/core/V20261223090000__tenant_scoped_dynamic_keys.sql
\ir ../../platform/src/main/resources/db/migration/core/V20261223090000__tenant_scoped_dynamic_keys.sql
INSERT INTO mt_item VALUES ('p3',2,'S',NULL,NULL);
DO $$
DECLARE
    candidate mt_item;
BEGIN
    FOR candidate IN SELECT * FROM (VALUES
        ('p4',1,'S',NULL,NULL), ('p5',NULL,'S2',NULL,NULL),
        ('p1',3,'T',NULL,NULL), ('p6',3,'T','O',NULL), ('p7',3,'T',NULL,'C')
    ) AS cases LOOP
        BEGIN
            INSERT INTO mt_item SELECT candidate.*;
            RAISE EXCEPTION 'Unexpected duplicate accepted %', candidate;
        EXCEPTION WHEN unique_violation THEN
            NULL;
        END;
    END LOOP;
END $$;
ROLLBACK;

-- Run with psql -X -v ON_ERROR_STOP=1. Exercise the real migration in a rolled-back schema.
BEGIN;
CREATE SCHEMA metadata_scope_test;
SET LOCAL search_path = metadata_scope_test;
CREATE SEQUENCE ab_metadata_cache_token;
CREATE TABLE ab_meta_model (tenant_id bigint);
CREATE TABLE ab_meta_field (tenant_id bigint);
CREATE TABLE ab_meta_model_field_binding (tenant_id bigint);
CREATE TABLE ab_meta_field_dict_binding (tenant_id bigint);
CREATE TABLE ab_dict (tenant_id bigint, code text);
CREATE TABLE ab_dict_item (tenant_id bigint, dict_id bigint);
\ir ../../platform/src/main/resources/db/migration/core/V20261223223000__metadata_scope_revision.sql
INSERT INTO ab_dict VALUES (1, 'size'), (2, 'size');
INSERT INTO ab_meta_field VALUES (1);
INSERT INTO ab_dict_item VALUES (1, 7), (1, 8), (2, 7);
CREATE TABLE initial AS SELECT * FROM ab_metadata_scope_revision;
SAVEPOINT before_move;
UPDATE ab_dict_item SET tenant_id=2, dict_id=9 WHERE tenant_id=1 AND dict_id=7;
DO $$
BEGIN
    IF (SELECT count(*) FROM ab_metadata_scope_revision) <> 7
       OR NOT EXISTS (SELECT FROM ab_metadata_scope_revision WHERE tenant_id=2 AND scope_key='items:9')
       OR (SELECT count(*) FROM (SELECT * FROM initial EXCEPT SELECT * FROM ab_metadata_scope_revision) d) <> 1
       OR EXISTS (SELECT FROM initial JOIN ab_metadata_scope_revision USING (tenant_id,scope_key,revision)
                  WHERE tenant_id=1 AND scope_key='items:7') THEN
        RAISE EXCEPTION 'Move must invalidate both identities and no unrelated entries';
    END IF;
END $$;
ROLLBACK TO before_move;
DO $$
BEGIN
    IF EXISTS (TABLE initial EXCEPT TABLE ab_metadata_scope_revision)
        OR EXISTS (TABLE ab_metadata_scope_revision EXCEPT TABLE initial) THEN
        RAISE EXCEPTION 'Rollback changed committed revisions';
    END IF;
END $$;
UPDATE ab_dict SET code='color' WHERE tenant_id=1;
DELETE FROM ab_dict_item WHERE tenant_id=2;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM ab_metadata_scope_revision WHERE tenant_id=1 AND scope_key='current:color')
       OR (SELECT count(*) FROM ab_metadata_scope_revision r JOIN initial i USING (tenant_id,scope_key)
           WHERE r.revision <> i.revision AND ((tenant_id=1 AND scope_key='current:size')
                OR (tenant_id=2 AND scope_key='items:7'))) <> 2 THEN
        RAISE EXCEPTION 'Rename or delete left stale data';
    END IF;
END $$;
ROLLBACK;

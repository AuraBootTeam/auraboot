-- Exercise the production triggers on an isolated schema, including old/new relationships.
BEGIN;
CREATE SCHEMA model_cache_test;
SET LOCAL search_path = model_cache_test;
CREATE SEQUENCE ab_metadata_cache_token;
CREATE TABLE ab_meta_model (tenant_id bigint, id bigint, pid text);
CREATE TABLE ab_meta_field (tenant_id bigint, id bigint, pid text);
CREATE TABLE ab_meta_model_field_binding (tenant_id bigint, model_id bigint, field_id bigint, deleted_flag boolean);
CREATE TABLE ab_meta_field_dict_binding (tenant_id bigint, field_pid text);
CREATE TABLE ab_dict (tenant_id bigint, code text);
CREATE TABLE ab_dict_item (tenant_id bigint, dict_id bigint);
\ir ../../platform/src/main/resources/db/migration/core/V20261223223000__metadata_scope_revision.sql
\ir ../../platform/src/main/resources/db/migration/core/V20261223224500__model_field_cache_scopes.sql
INSERT INTO ab_meta_model VALUES (1,1,'a'), (1,2,'b'), (1,3,'c'), (2,1,'a');
INSERT INTO ab_meta_field VALUES (1,1,'shared'), (1,2,'solo'), (2,1,'shared');
INSERT INTO ab_meta_model_field_binding VALUES (1,1,1,false), (1,2,1,false), (1,3,2,false), (2,1,1,false);
CREATE TABLE previous AS TABLE ab_metadata_scope_revision;
CREATE FUNCTION verify_changed(expected text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE actual text[];
BEGIN
    SELECT array_agg(tenant_id || '/' || scope_key ORDER BY tenant_id, scope_key)
    INTO actual FROM (TABLE ab_metadata_scope_revision EXCEPT TABLE previous) changed
    WHERE scope_key LIKE 'model:%';
    IF actual IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'Expected % but changed %', expected, actual;
    END IF;
    DELETE FROM previous;
    INSERT INTO previous TABLE ab_metadata_scope_revision;
END $$;
UPDATE ab_meta_field SET pid=pid WHERE tenant_id=1 AND id=1;
SELECT verify_changed(ARRAY['1/model:a','1/model:b']);
INSERT INTO ab_meta_field_dict_binding VALUES (1,'shared');
SELECT verify_changed(ARRAY['1/model:a','1/model:b']);
UPDATE ab_meta_field_dict_binding SET field_pid='solo';
SELECT verify_changed(ARRAY['1/model:a','1/model:b','1/model:c']);
DELETE FROM ab_meta_field_dict_binding;
SELECT verify_changed(ARRAY['1/model:c']);
UPDATE ab_meta_model_field_binding SET model_id=3 WHERE tenant_id=1 AND model_id=2;
SELECT verify_changed(ARRAY['1/model:b','1/model:c']);
DELETE FROM ab_meta_model_field_binding WHERE tenant_id=2;
SELECT verify_changed(ARRAY['2/model:a']);
UPDATE ab_meta_model SET pid='d' WHERE tenant_id=1 AND id=3;
SELECT verify_changed(ARRAY['1/model:c','1/model:d']);
SAVEPOINT before_edit;
UPDATE ab_meta_model SET pid='moved',tenant_id=2 WHERE tenant_id=1 AND id=2;
SELECT verify_changed(ARRAY['1/model:b','2/model:moved']);
ROLLBACK TO before_edit;
SELECT verify_changed(NULL);
ROLLBACK;

-- Published titles and CRUD descriptors change independently from page schemas.
DO $$
DECLARE
    source text;
BEGIN
    FOREACH source IN ARRAY ARRAY['ab_i18n_resource','ab_command_definition'] LOOP
        EXECUTE format('CREATE TRIGGER page_projection_generation AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_runtime_generation_changed(%L)',source,'runtime:projection');
        EXECUTE format('CREATE TRIGGER page_projection_reset AFTER TRUNCATE ON %I
                        FOR EACH STATEMENT EXECUTE FUNCTION ab_runtime_generation_changed()',source);
    END LOOP;
END;
$$;
INSERT INTO ab_metadata_scope_revision (tenant_id,scope_key,revision)
VALUES (0,'runtime:projection-ready',nextval('ab_metadata_cache_token'));

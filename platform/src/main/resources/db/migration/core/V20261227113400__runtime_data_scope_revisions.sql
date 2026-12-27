-- Keep data-policy changes independent of login, menu and page generations.
DO $$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT * FROM (VALUES
          ('ab_data_permission_policy','runtime:policies'),
          ('ab_data_permission_role_binding','runtime:policies'),
          ('ab_user_data_domain','runtime:domains'),
          ('ab_data_domain','runtime:domains')
        ) AS sources(tbl,scope)
    LOOP
        EXECUTE format('CREATE TRIGGER runtime_generation AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_runtime_generation_changed(%L)',entry.tbl,entry.scope);
        EXECUTE format('CREATE TRIGGER runtime_reset AFTER TRUNCATE ON %I
                        FOR EACH STATEMENT EXECUTE FUNCTION ab_runtime_generation_changed()',entry.tbl);
    END LOOP;
END;
$$;

-- Do not reuse unversioned data during a rolling upgrade.
INSERT INTO ab_metadata_scope_revision (tenant_id,scope_key,revision)
VALUES (0,'runtime:policy-inputs-ready',nextval('ab_metadata_cache_token'));

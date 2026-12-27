-- Separate frequently edited views from shell configuration. Source rows and
-- revisions commit together, including both tenants when a row changes owner.
DO $$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT * FROM (VALUES
          ('ab_user_preference','runtime:shell'),
          ('ab_tenant_preference','runtime:shell'),
          ('ab_role_navigation_state','runtime:shell'),
          ('ab_role_navigation_menu','runtime:shell'),
          ('ab_subject_permission','runtime:shell'),
          ('ab_saved_view','runtime:views'),
          ('ab_saved_view_chip_pin','runtime:views'),
          ('ab_team','runtime:views'),
          ('ab_team_member','runtime:views')
        ) AS sources(tbl,scope)
    LOOP
        EXECUTE format('CREATE TRIGGER runtime_generation AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_runtime_generation_changed(%L)',entry.tbl,entry.scope);
        EXECUTE format('CREATE TRIGGER runtime_reset AFTER TRUNCATE ON %I
                        FOR EACH STATEMENT EXECUTE FUNCTION ab_runtime_generation_changed()',entry.tbl);
    END LOOP;
END;
$$;

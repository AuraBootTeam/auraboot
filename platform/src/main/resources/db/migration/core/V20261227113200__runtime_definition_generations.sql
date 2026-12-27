-- Invalidation is transactional. A rollback keeps the old generation, and moves
-- retire both scopes. Tenant 0 denotes global rows (or whole-table truncation).
CREATE FUNCTION ab_runtime_generation_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    old_tenant bigint;
    new_tenant bigint;
    old_key text;
    new_key text;
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        INSERT INTO ab_metadata_scope_revision (tenant_id,scope_key,revision)
        VALUES (0,'runtime:reset',nextval('ab_metadata_cache_token'))
        ON CONFLICT (tenant_id,scope_key) DO UPDATE SET revision=excluded.revision;
        RETURN NULL;
    END IF;

    IF TG_TABLE_NAME = 'ab_user' THEN
        old_tenant := 0;
        new_tenant := 0;
        IF TG_OP <> 'INSERT' THEN old_key := 'runtime:user:' || OLD.pid; END IF;
        IF TG_OP <> 'DELETE' THEN new_key := 'runtime:user:' || NEW.pid; END IF;
    ELSE
        IF TG_OP <> 'INSERT' THEN old_tenant := COALESCE(OLD.tenant_id,0); END IF;
        IF TG_OP <> 'DELETE' THEN new_tenant := COALESCE(NEW.tenant_id,0); END IF;
        old_key := TG_ARGV[0];
        new_key := TG_ARGV[0];
    END IF;
    INSERT INTO ab_metadata_scope_revision (tenant_id,scope_key,revision)
    SELECT t,k,nextval('ab_metadata_cache_token')
    FROM (VALUES (old_tenant,old_key),(new_tenant,new_key)) AS changed(t,k)
    WHERE t IS NOT NULL AND k IS NOT NULL
    GROUP BY t,k ORDER BY t,k
    ON CONFLICT (tenant_id,scope_key) DO UPDATE SET revision=excluded.revision;
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT * FROM (VALUES
          ('ab_user','runtime:user'),
          ('ab_user_role','runtime:membership'),
          ('ab_tenant_member','runtime:membership'),
          ('ab_environment','runtime:membership'),
          ('ab_role','runtime:access'),
          ('ab_role_permission','runtime:access'),
          ('ab_permission','runtime:access'),
          ('ab_role_data_scope','runtime:access'),
          ('ab_field_mask_config','runtime:access'),
          ('ab_page_schema','runtime:page'),
          ('ab_authoring_release_channel','runtime:page'),
          ('ab_authoring_release','runtime:page'),
          ('ab_authoring_release_item','runtime:page'),
          ('ab_plugin','runtime:page'),
          ('ab_page_schema_contribution','runtime:page'),
          ('ab_meta_model','runtime:page')
        ) AS sources(tbl,scope)
    LOOP
        EXECUTE format('CREATE TRIGGER runtime_generation AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_runtime_generation_changed(%L)',entry.tbl,entry.scope);
        EXECUTE format('CREATE TRIGGER runtime_reset AFTER TRUNCATE ON %I
                        FOR EACH STATEMENT EXECUTE FUNCTION ab_runtime_generation_changed()',entry.tbl);
    END LOOP;
END;
$$;

-- Return an exact vector, never MAX(revision): independent transactions may
-- allocate sequence numbers and commit in opposite orders.
CREATE FUNCTION ab_runtime_generation(t bigint, scope text) RETURNS bigint
LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT revision FROM ab_metadata_scope_revision
        WHERE tenant_id=t AND scope_key=scope),0);
$$;

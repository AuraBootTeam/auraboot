-- Keep the original tenant clock ticking for rolling upgrades. Only the
-- catalogue cache uses these finer clocks. Untouched scopes start at zero.
CREATE TABLE ab_metadata_scope_revision (
    tenant_id bigint NOT NULL,
    scope_key text NOT NULL,
    revision bigint NOT NULL,
    PRIMARY KEY (tenant_id, scope_key)
);

CREATE FUNCTION ab_advance_metadata_scope_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    old_tenant bigint;
    new_tenant bigint;
    old_key text := 'fields';
    new_key text := 'fields';
BEGIN
    IF TG_OP <> 'INSERT' THEN
        old_tenant := OLD.tenant_id;
        IF TG_TABLE_NAME = 'ab_dict' THEN
            old_key := 'current:' || OLD.code;
        ELSIF TG_TABLE_NAME = 'ab_dict_item' THEN
            old_key := 'items:' || OLD.dict_id;
        END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        new_tenant := NEW.tenant_id;
        IF TG_TABLE_NAME = 'ab_dict' THEN
            new_key := 'current:' || NEW.code;
        ELSIF TG_TABLE_NAME = 'ab_dict_item' THEN
            new_key := 'items:' || NEW.dict_id;
        END IF;
    END IF;

    -- A move or rename invalidates both identities. Keep deletion markers
    -- so a pre-migration v0 entry cannot reappear after a delete.
    INSERT INTO ab_metadata_scope_revision (tenant_id, scope_key, revision)
    SELECT t, k, nextval('ab_metadata_cache_token')
    FROM (VALUES (old_tenant, old_key), (new_tenant, new_key)) AS s(t, k)
    WHERE t IS NOT NULL AND k IS NOT NULL
    GROUP BY t, k ORDER BY t, k
    ON CONFLICT (tenant_id, scope_key) DO UPDATE SET revision = excluded.revision;
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['ab_meta_model', 'ab_meta_field', 'ab_meta_model_field_binding',
            'ab_meta_field_dict_binding', 'ab_dict', 'ab_dict_item']
    LOOP
        EXECUTE format('CREATE TRIGGER advance_metadata_scope AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_advance_metadata_scope_revision()', relation);
    END LOOP;
END;
$$;

-- The counter lives in the same transaction as metadata edits. Sequence tokens
-- are never reused, even if a transaction primed a cache and then rolled back.
CREATE SEQUENCE ab_metadata_cache_token;
CREATE TABLE ab_metadata_cache_revision (
    tenant_id bigint PRIMARY KEY,
    revision bigint NOT NULL
);

CREATE FUNCTION ab_advance_metadata_cache_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    affected bigint;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.tenant_id IS NOT NULL AND OLD.tenant_id IS DISTINCT FROM NEW.tenant_id THEN
        INSERT INTO ab_metadata_cache_revision VALUES (OLD.tenant_id, nextval('ab_metadata_cache_token'))
        ON CONFLICT (tenant_id) DO UPDATE SET revision = excluded.revision;
    END IF;
    affected := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
    IF affected IS NOT NULL THEN
        INSERT INTO ab_metadata_cache_revision VALUES (affected, nextval('ab_metadata_cache_token'))
        ON CONFLICT (tenant_id) DO UPDATE SET revision = excluded.revision;
    END IF;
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
        EXECUTE format('CREATE TRIGGER advance_metadata_revision AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_advance_metadata_cache_revision()', relation);
    END LOOP;
END;
$$;

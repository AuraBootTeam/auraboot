-- Keep the old fields clock for readers during a rolling upgrade.
-- Derive affected models from both row images, including shared fields.
CREATE FUNCTION ab_touch_model_cache() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    image record;
    target_model bigint;
    target_field bigint;
    target_pid text;
    field_pid_key text;
BEGIN
    FOR side IN 1..2 LOOP
        IF side = 1 THEN
            IF TG_OP = 'INSERT' THEN CONTINUE; END IF;
            image := OLD;
        ELSE
            IF TG_OP = 'DELETE' THEN CONTINUE; END IF;
            IF TG_OP = 'UPDATE' AND OLD.tenant_id IS NOT DISTINCT FROM NEW.tenant_id THEN
                CASE TG_TABLE_NAME
                    WHEN 'ab_meta_model' THEN
                        IF OLD.pid IS NOT DISTINCT FROM NEW.pid THEN CONTINUE; END IF;
                    WHEN 'ab_meta_model_field_binding' THEN
                        IF OLD.model_id IS NOT DISTINCT FROM NEW.model_id THEN CONTINUE; END IF;
                    WHEN 'ab_meta_field' THEN
                        IF OLD.id IS NOT DISTINCT FROM NEW.id THEN CONTINUE; END IF;
                    WHEN 'ab_meta_field_dict_binding' THEN
                        IF OLD.field_pid IS NOT DISTINCT FROM NEW.field_pid THEN CONTINUE; END IF;
                END CASE;
            END IF;
            image := NEW;
        END IF;
        IF image.tenant_id IS NULL THEN CONTINUE; END IF;
        CASE TG_TABLE_NAME
            WHEN 'ab_meta_model' THEN target_pid := image.pid;
            WHEN 'ab_meta_model_field_binding' THEN target_model := image.model_id;
            WHEN 'ab_meta_field' THEN target_field := image.id;
            WHEN 'ab_meta_field_dict_binding' THEN field_pid_key := image.field_pid;
        END CASE;

        INSERT INTO ab_metadata_scope_revision (tenant_id, scope_key, revision)
        SELECT image.tenant_id, 'model:' || affected.pid, nextval('ab_metadata_cache_token')
        FROM (
            SELECT target_pid AS pid WHERE target_pid IS NOT NULL
            UNION
            SELECT m.pid FROM ab_meta_model m
            WHERE m.tenant_id = image.tenant_id AND m.id = target_model
            UNION
            SELECT m.pid FROM ab_meta_model_field_binding b
            JOIN ab_meta_model m ON m.id=b.model_id AND m.tenant_id=b.tenant_id
            WHERE b.tenant_id=image.tenant_id AND NOT b.deleted_flag
              AND b.field_id = COALESCE(target_field,
                  (SELECT f.id FROM ab_meta_field f
                   WHERE f.tenant_id=image.tenant_id AND f.pid=field_pid_key))
        ) affected
        ORDER BY affected.pid
        ON CONFLICT (tenant_id, scope_key) DO UPDATE SET revision=excluded.revision;
    END LOOP;
    RETURN NULL;
END;
$$;

DO $$
DECLARE
    relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['ab_meta_model', 'ab_meta_field',
            'ab_meta_model_field_binding', 'ab_meta_field_dict_binding']
    LOOP
        EXECUTE format('CREATE TRIGGER touch_model_cache AFTER INSERT OR UPDATE OR DELETE ON %I
                        FOR EACH ROW EXECUTE FUNCTION ab_touch_model_cache()', relation);
    END LOOP;
END;
$$;

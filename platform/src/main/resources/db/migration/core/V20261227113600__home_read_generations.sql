-- Cross-space labels depend on all of the actor's memberships, not just the
-- tenant selected in the JWT. Every write and its revision commit together.
CREATE FUNCTION ab_home_generation_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    before_user bigint;
    after_user bigint;
BEGIN
    IF TG_TABLE_NAME = 'ab_tenant_member' THEN
        IF TG_OP <> 'INSERT' THEN before_user := OLD.user_id; END IF;
        IF TG_OP <> 'DELETE' THEN after_user := NEW.user_id; END IF;
    ELSIF TG_TABLE_NAME = 'ab_user_role' THEN
        IF TG_OP <> 'INSERT' THEN
            SELECT user_id INTO before_user FROM ab_tenant_member WHERE id=OLD.member_id;
        END IF;
        IF TG_OP <> 'DELETE' THEN
            SELECT user_id INTO after_user FROM ab_tenant_member WHERE id=NEW.member_id;
        END IF;
    END IF;

    INSERT INTO ab_metadata_scope_revision(tenant_id,scope_key,revision)
    SELECT 0, k, nextval('ab_metadata_cache_token')
    FROM (VALUES
        (CASE WHEN TG_OP <> 'INSERT' THEN COALESCE('home:member:' || before_user,TG_ARGV[0]) END),
        (CASE WHEN TG_OP <> 'DELETE' THEN COALESCE('home:member:' || after_user,TG_ARGV[0]) END)
    ) AS affected(k)
    WHERE k IS NOT NULL GROUP BY k ORDER BY k
    ON CONFLICT (tenant_id,scope_key) DO UPDATE SET revision=excluded.revision;
    RETURN NULL;
END;
$$;

CREATE TRIGGER home_revision AFTER INSERT OR UPDATE OR DELETE ON ab_bootstrap
FOR EACH STATEMENT EXECUTE FUNCTION ab_home_generation_changed('home:bootstrap');
CREATE TRIGGER home_revision AFTER INSERT OR UPDATE OF name,display_name,deleted_flag,id OR DELETE ON ab_tenant
FOR EACH STATEMENT EXECUTE FUNCTION ab_home_generation_changed('home:spaces');
CREATE TRIGGER home_revision AFTER INSERT OR UPDATE OF id,tenant_id,code,deleted_flag OR DELETE ON ab_role
FOR EACH STATEMENT EXECUTE FUNCTION ab_home_generation_changed('home:spaces');
CREATE TRIGGER home_revision AFTER INSERT OR UPDATE OF id,tenant_id,user_id,status,deleted_flag,created_at OR DELETE ON ab_tenant_member
FOR EACH ROW EXECUTE FUNCTION ab_home_generation_changed('home:spaces');
CREATE TRIGGER home_revision AFTER INSERT OR UPDATE OF member_id,tenant_id,role_id,deleted_flag OR DELETE ON ab_user_role
FOR EACH ROW EXECUTE FUNCTION ab_home_generation_changed('home:spaces');
CREATE TRIGGER home_revision AFTER INSERT OR UPDATE OR DELETE ON ab_dashboard
FOR EACH ROW EXECUTE FUNCTION ab_runtime_generation_changed('home:layout');

DO $$
DECLARE source text;
BEGIN
    FOREACH source IN ARRAY ARRAY['ab_bootstrap','ab_tenant','ab_role','ab_tenant_member','ab_user_role','ab_dashboard'] LOOP
        EXECUTE format('CREATE TRIGGER home_reset AFTER TRUNCATE ON %I
                        FOR EACH STATEMENT EXECUTE FUNCTION ab_runtime_generation_changed()', source);
    END LOOP;
END;
$$;
INSERT INTO ab_metadata_scope_revision (tenant_id,scope_key,revision)
VALUES (0,'home:ready',nextval('ab_metadata_cache_token'));

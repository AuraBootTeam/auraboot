-- Advance the tenant generation in the same transaction as the source change.
CREATE FUNCTION ab_advance_navigation_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    before_tenant bigint;
    after_tenant bigint;
BEGIN
    IF TG_OP <> 'INSERT' THEN before_tenant := OLD.tenant_id; END IF;
    IF TG_OP <> 'DELETE' THEN after_tenant := NEW.tenant_id; END IF;
    INSERT INTO ab_metadata_scope_revision (tenant_id, scope_key, revision)
    SELECT t, 'navigation', nextval('ab_metadata_cache_token')
    FROM (VALUES (before_tenant), (after_tenant)) AS tenants(t)
    WHERE t IS NOT NULL GROUP BY t ORDER BY t
    ON CONFLICT (tenant_id, scope_key) DO UPDATE SET revision = excluded.revision;
    RETURN NULL;
END;
$$;

CREATE TRIGGER ab_menu_navigation_revision AFTER INSERT OR UPDATE OR DELETE ON ab_menu
FOR EACH ROW EXECUTE FUNCTION ab_advance_navigation_revision();
CREATE TRIGGER ab_custom_navigation_revision AFTER INSERT OR UPDATE OR DELETE ON ab_navigation_customization
FOR EACH ROW EXECUTE FUNCTION ab_advance_navigation_revision();
CREATE TRIGGER ab_page_navigation_revision AFTER INSERT OR UPDATE OR DELETE ON ab_page_schema
FOR EACH ROW EXECUTE FUNCTION ab_advance_navigation_revision();

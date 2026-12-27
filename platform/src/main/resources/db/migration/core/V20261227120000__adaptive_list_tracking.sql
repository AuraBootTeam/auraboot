-- Adaptive physical lists. A generation names one tenant, table incarnation
-- and search definition. Only the background owner publishes a baseline.
CREATE TABLE ab_list_policy (
    generation bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    relation_id oid NOT NULL,
    table_name text NOT NULL,
    tenant_id bigint NOT NULL,
    tracked text[] NOT NULL,
    paging boolean NOT NULL,
    definition text,
    total bigint,
    revision bigint NOT NULL DEFAULT nextval('public.ab_metadata_cache_token'),
    touched_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (relation_id,tenant_id)
);

CREATE TABLE ab_list_anchor (
    tenant_id bigint NOT NULL,
    generation bigint NOT NULL REFERENCES public.ab_list_policy ON DELETE CASCADE,
    position bigint NOT NULL,
    stamp timestamptz NOT NULL,
    pid text NOT NULL,
    PRIMARY KEY (generation,stamp,pid)
);
CREATE INDEX ab_list_anchor_rank ON public.ab_list_anchor(generation,position);

-- Append, never update a shared counter on the business write path. A multi-row
-- statement, transaction rollback and a tenant move follow PostgreSQL visibility.
CREATE TABLE ab_list_change (
    tenant_id bigint NOT NULL,
    generation bigint NOT NULL,
    event_id bigint GENERATED ALWAYS AS IDENTITY,
    prior_stamp timestamptz,
    prior_pid text,
    next_stamp timestamptz,
    next_pid text,
    dirty boolean NOT NULL,
    reset_table boolean NOT NULL DEFAULT false,
    PRIMARY KEY (generation,event_id)
);

CREATE FUNCTION public.ab_capture_list_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    scope_id bigint := TG_ARGV[0]::bigint;
    owner_id bigint := TG_ARGV[1]::bigint;
    prev record;
    curr record;
    old_set refcursor;
    new_set refcursor;
    changed boolean;
    previous_values jsonb;
    current_values jsonb;
    col text;
    batch boolean := TG_OP='TRUNCATE';
BEGIN
    -- Never copy an import into the journal. Inspect at most 65 transition
    -- tuples per side. A reset forces exact reads until the policy is retired.
    IF TG_OP='INSERT' THEN
        batch := EXISTS (SELECT FROM current_rows WHERE tenant_id=owner_id OFFSET 64);
    END IF;
    IF TG_OP='DELETE' THEN
        batch := batch OR EXISTS (SELECT FROM previous_rows WHERE tenant_id=owner_id OFFSET 64);
    END IF;
    IF TG_OP='UPDATE' AND NOT batch THEN
        -- A large cross-tenant statement should not walk every foreign row
        -- in PL/pgSQL. Invalidate only the tenants that participated.
        IF EXISTS (SELECT FROM current_rows OFFSET 64) THEN
            IF NOT EXISTS(SELECT FROM current_rows WHERE tenant_id=owner_id)
               AND NOT EXISTS(SELECT FROM previous_rows WHERE tenant_id=owner_id) THEN
                RETURN NULL;
            END IF;
            batch := true;
        END IF;
    END IF;
    IF batch THEN
        INSERT INTO public.ab_list_change(tenant_id,generation,dirty,reset_table) VALUES(owner_id,scope_id,true,true);
        RETURN NULL;
    END IF;
    IF TG_OP='INSERT' THEN
        INSERT INTO public.ab_list_change(tenant_id,generation,next_stamp,next_pid,dirty)
        SELECT owner_id,scope_id,updated_at,pid,true FROM current_rows WHERE tenant_id=owner_id;
    ELSIF TG_OP='DELETE' THEN
        INSERT INTO public.ab_list_change(tenant_id,generation,prior_stamp,prior_pid,dirty)
        SELECT owner_id,scope_id,updated_at,pid,true FROM previous_rows WHERE tenant_id=owner_id;
    ELSE
        -- Pairing order cannot affect the signed rank changes. If PostgreSQL
        -- changes the order of equal projections we only miss a cache hit.
        OPEN old_set FOR SELECT * FROM previous_rows;
        OPEN new_set FOR SELECT * FROM current_rows;
        LOOP
            FETCH old_set INTO prev;
            EXIT WHEN NOT FOUND;
            FETCH new_set INTO curr;
            IF NOT FOUND THEN
                INSERT INTO public.ab_list_change(tenant_id,generation,dirty,reset_table) VALUES(owner_id,scope_id,true,true);
                EXIT;
            END IF;
            IF prev.tenant_id IS DISTINCT FROM owner_id AND curr.tenant_id IS DISTINCT FROM owner_id THEN
                CONTINUE;
            END IF;
            changed := prev.tenant_id IS DISTINCT FROM curr.tenant_id;
            IF NOT changed AND TG_ARGV[2] <> '' THEN
                previous_values := to_jsonb(prev);
                current_values := to_jsonb(curr);
                FOREACH col IN ARRAY string_to_array(TG_ARGV[2],',') LOOP
                    IF previous_values->col IS DISTINCT FROM current_values->col THEN
                        changed := true;
                        EXIT;
                    END IF;
                END LOOP;
            END IF;
            IF NOT changed AND (TG_ARGV[3]='false' OR
                  (prev.updated_at IS NOT DISTINCT FROM curr.updated_at AND prev.pid=curr.pid)) THEN
                CONTINUE;
            END IF;
            INSERT INTO public.ab_list_change(tenant_id,generation,prior_stamp,prior_pid,next_stamp,next_pid,dirty)
            VALUES(owner_id,scope_id,CASE WHEN prev.tenant_id=owner_id THEN prev.updated_at END,
                   CASE WHEN prev.tenant_id=owner_id THEN prev.pid END,
                   CASE WHEN curr.tenant_id=owner_id THEN curr.updated_at END,
                   CASE WHEN curr.tenant_id=owner_id THEN curr.pid END,changed);
        END LOOP;
        CLOSE old_set;
        CLOSE new_set;
    END IF;
    RETURN NULL;
END $$;

-- A column drop/re-add, type rewrite, or disabling and re-enabling a hook
-- requires a fresh baseline, even if column names stayed the same.
CREATE FUNCTION public.ab_list_definition(rel oid, tracked text[], token bigint) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT concat_ws('/',pg_relation_filenode(rel::regclass),
        (SELECT string_agg(a.attnum||':'||a.xmin::text,',' ORDER BY a.attnum)
         FROM pg_attribute a WHERE a.attrelid=rel AND NOT a.attisdropped
          AND (a.attname IN ('tenant_id','pid','updated_at') OR a.attname::text=ANY(tracked))),
        (SELECT string_agg(t.oid||':'||t.xmin::text,',' ORDER BY t.oid)
         FROM pg_trigger t WHERE t.tgrelid=rel AND t.tgname::text=ANY(ARRAY[
             'ab_list_insert_'||token,'ab_list_update_'||token,'ab_list_delete_'||token,'ab_list_reset_'||token])))
$$;

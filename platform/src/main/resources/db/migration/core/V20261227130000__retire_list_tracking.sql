-- Stop old adaptive workers before upgrading. Drop only triggers bound to
-- the retired functions, including on tables renamed after installation.
SET LOCAL lock_timeout = '5s';
DO $cleanup$
DECLARE
    item record;
BEGIN
    FOR item IN
        SELECT t.tgname, n.nspname, c.relname
        FROM pg_catalog.pg_trigger t
        JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
        WHERE NOT t.tgisinternal AND p.pronamespace='public'::regnamespace
          AND ((p.proname='ab_capture_list_change' AND t.tgname ~ '^ab_list_(insert|update|delete|reset)_[0-9]+$')
            OR (p.proname ~ '^ab_list_update_fn_[0-9]+$' AND t.tgname=replace(p.proname,'_fn_','_')
                AND p.prosrc LIKE '%ab_list_change%')
            OR (p.proname='ab_list_delta_changed' AND t.tgname IN
                ('ab_list_insert','ab_list_update','ab_list_delete','ab_list_truncate'))
            OR (p.proname='ab_list_count_changed' AND t.tgname='ab_list_count_revision')
            OR (p.proname='ab_list_profile_changed' AND t.tgname='ab_list_profile_update'))
        ORDER BY c.oid,t.tgname
    LOOP
        EXECUTE format('DROP TRIGGER %I ON %I.%I',item.tgname,item.nspname,item.relname);
    END LOOP;

    -- Orphaned generated functions can survive a dropped table. Never CASCADE.
    FOR item IN
        SELECT proname FROM pg_catalog.pg_proc
        WHERE pronamespace='public'::regnamespace AND pronargs=0 AND prorettype='trigger'::regtype
          AND proname ~ '^ab_list_update_fn_[0-9]+$' AND prosrc LIKE '%ab_list_change%'
    LOOP
        EXECUTE format('DROP FUNCTION public.%I()',item.proname);
    END LOOP;
END $cleanup$;

DROP FUNCTION IF EXISTS public.ab_list_definition(oid,text[],bigint);
DROP FUNCTION IF EXISTS public.ab_capture_list_change();
DROP FUNCTION IF EXISTS public.ab_list_delta_changed();
DROP FUNCTION IF EXISTS public.ab_list_profile_changed();
DROP FUNCTION IF EXISTS public.ab_list_count_changed();
DROP TABLE IF EXISTS public.ab_list_read_profile;
DROP TABLE IF EXISTS public.ab_list_anchor;
DROP TABLE IF EXISTS public.ab_list_change;
DROP TABLE IF EXISTS public.ab_list_policy;

-- Keep the shared metadata, authorization and runtime generation infrastructure.
DELETE FROM public.ab_metadata_scope_revision
WHERE scope_key ~ '^list:(rows|size|order|search):[0-9]+$';

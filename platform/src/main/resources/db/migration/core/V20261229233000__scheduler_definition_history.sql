-- The existing globally unique pid is also the identity across physical deletion.
-- Seed the current state without guessing any pre-migration history or replay time.
ALTER TABLE public.ab_scheduled_task
    ADD COLUMN definition_revision bigint NOT NULL DEFAULT 1 CHECK (definition_revision > 0);

CREATE TABLE public.ab_schedule_definition_change (
    task_pid varchar(32) NOT NULL,
    revision bigint NOT NULL CHECK (revision > 0),
    tenant_id bigint,
    operation varchar(12) NOT NULL CHECK (operation IN ('BASELINE','CREATE','EDIT','ENABLE','DISABLE','DELETE')),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    source_role name NOT NULL DEFAULT session_user,
    PRIMARY KEY (task_pid,revision)
);

INSERT INTO public.ab_schedule_definition_change (task_pid, revision, tenant_id, operation)
SELECT pid,definition_revision,tenant_id,'BASELINE' FROM public.ab_scheduled_task;

CREATE FUNCTION public.ab_schedule_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.definition_revision := 1;
        RETURN NEW;
    END IF;
    IF (NEW.pid,NEW.id,NEW.tenant_id) IS DISTINCT FROM (OLD.pid,OLD.id,OLD.tenant_id) THEN
        RAISE EXCEPTION 'Scheduled task identity cannot be reassigned';
    END IF;
    NEW.definition_revision := OLD.definition_revision;
    -- A legacy completion must not be allowed to erase an edited plan.
    IF NEW.last_run_at IS DISTINCT FROM OLD.last_run_at AND
       NEW.next_run_at IS DISTINCT FROM OLD.next_run_at THEN
        RAISE EXCEPTION 'Execution history cannot change a schedule';
    END IF;
    -- The remote job ID and sync status are receipts. The executor app and engine are definition inputs.
    IF (to_jsonb(NEW) - ARRAY['last_run_at','updated_at','updated_by','external_job_id','external_sync_status','external_sync_error'])
        IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['last_run_at','updated_at','updated_by','external_job_id','external_sync_status','external_sync_error']) THEN
        NEW.definition_revision := OLD.definition_revision + 1;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.ab_schedule_record_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    action text;
BEGIN
    IF TG_OP = 'DELETE' THEN
        INSERT INTO public.ab_schedule_definition_change(task_pid,revision,tenant_id,operation)
        VALUES (OLD.pid,OLD.definition_revision+1,OLD.tenant_id,'DELETE');
        RETURN OLD;
    END IF;
    IF TG_OP = 'INSERT' THEN
        -- A tombstoned pid already has revision 1. The PK prevents concurrent reuse.
        action := 'CREATE';
    ELSIF NEW.definition_revision = OLD.definition_revision THEN
        RETURN NEW;
    ELSIF NEW.enabled IS DISTINCT FROM OLD.enabled THEN
        action := CASE WHEN NEW.enabled THEN 'ENABLE' ELSE 'DISABLE' END;
    ELSE
        action := 'EDIT';
    END IF;
    INSERT INTO public.ab_schedule_definition_change(task_pid,revision,tenant_id,operation)
    VALUES (NEW.pid,NEW.definition_revision,NEW.tenant_id,action);
    RETURN NEW;
END $$;

CREATE TRIGGER ab_schedule_revision BEFORE INSERT OR UPDATE ON public.ab_scheduled_task
FOR EACH ROW EXECUTE FUNCTION public.ab_schedule_revision();
CREATE TRIGGER ab_schedule_record_change AFTER INSERT OR UPDATE OR DELETE ON public.ab_scheduled_task
FOR EACH ROW EXECUTE FUNCTION public.ab_schedule_record_change();

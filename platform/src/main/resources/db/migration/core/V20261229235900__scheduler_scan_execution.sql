-- Freeze the accepted timeout. Older work without a provable timeout requires review.
ALTER TABLE public.ab_schedule_trigger ADD COLUMN timeout_ms bigint CHECK (timeout_ms > 0);
UPDATE public.ab_schedule_trigger t SET timeout_ms=d.timeout_ms
FROM public.ab_scheduled_task d WHERE t.task_pid=d.pid AND t.revision=d.definition_revision AND d.timeout_ms>0;

-- An accepted serial position is retired only by a proven terminal result.
ALTER TABLE public.ab_schedule_group ADD COLUMN retired_through bigint NOT NULL DEFAULT 0
    CHECK (retired_through BETWEEN 0 AND tail);

ALTER TABLE public.ab_schedule_work
    ADD COLUMN attempt bigint NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    ADD COLUMN owner_incarnation uuid,
    ADD COLUMN claim_token uuid,
    ADD COLUMN lease_until timestamptz,
    ADD COLUMN started_at timestamptz,
    ADD COLUMN finished_at timestamptz,
    ADD COLUMN resolution_ref uuid UNIQUE,
    ADD CONSTRAINT ab_scan_ownership CHECK (
        (state='PENDING' AND owner_incarnation IS NULL AND claim_token IS NULL AND lease_until IS NULL
            AND started_at IS NULL AND finished_at IS NULL AND resolution_ref IS NULL)
        OR (state<>'PENDING' AND attempt>0 AND owner_incarnation IS NOT NULL AND claim_token IS NOT NULL
            AND lease_until IS NOT NULL AND (started_at IS NOT NULL OR state='RUNNING')
            AND ((state IN ('RUNNING','UNKNOWN') AND finished_at IS NULL AND resolution_ref IS NULL)
                 OR (state IN ('SUCCEEDED','FAILED','CANCELLED') AND finished_at IS NOT NULL)))
    );

-- Rebuildable projection. Neither claiming nor recovering consults this table.
CREATE TABLE public.ab_schedule_result (
    work_ref uuid PRIMARY KEY REFERENCES public.ab_schedule_work(work_ref),
    state text NOT NULL CHECK (state IN ('UNKNOWN','SUCCEEDED','FAILED','CANCELLED')),
    attempt bigint NOT NULL CHECK (attempt>0),
    finished_at timestamptz,
    resolution_ref uuid
);

-- No implicit migration of active definitions. First supported contract: reviewed SYSTEM scans.
CREATE TABLE public.ab_schedule_cursor (
    task_pid varchar(32) PRIMARY KEY,
    revision bigint NOT NULL,
    domain_id uuid NOT NULL,
    scope_key text NOT NULL CHECK (scope_key = 'SYSTEM'),
    contract text NOT NULL,
    resource_key text NOT NULL,
    concurrency_policy text NOT NULL CHECK (concurrency_policy IN ('ALLOW','SERIAL_QUEUE')),
    anchor_at timestamptz NOT NULL,
    next_fire_at timestamptz NOT NULL CHECK (next_fire_at >= anchor_at),
    misfire text NOT NULL CHECK (misfire IN ('SKIP','ONCE','CATCH_UP')),
    grace_ms bigint NOT NULL CHECK (grace_ms >= 0),
    window_ms bigint NOT NULL CHECK (window_ms >= grace_ms),
    batch_limit integer NOT NULL CHECK (batch_limit BETWEEN 1 AND 1024),
    FOREIGN KEY (task_pid,revision) REFERENCES public.ab_schedule_definition_change(task_pid,revision)
);

CREATE INDEX ab_schedule_due ON public.ab_schedule_cursor(domain_id,next_fire_at,task_pid);

CREATE TABLE public.ab_schedule_group (
    domain_id uuid NOT NULL,
    scope_key text NOT NULL,
    resource_key text NOT NULL,
    concurrency_policy text NOT NULL CHECK (concurrency_policy IN ('ALLOW','SERIAL_QUEUE')),
    tail bigint NOT NULL DEFAULT 0 CHECK (tail >= 0),
    PRIMARY KEY (domain_id,scope_key,resource_key),
    UNIQUE (domain_id,scope_key,resource_key,concurrency_policy)
);
ALTER TABLE public.ab_schedule_cursor ADD FOREIGN KEY (domain_id,scope_key,resource_key,concurrency_policy)
    REFERENCES public.ab_schedule_group(domain_id,scope_key,resource_key,concurrency_policy);

CREATE TABLE public.ab_schedule_trigger (
    work_ref uuid PRIMARY KEY,
    domain_id uuid NOT NULL,
    scope_key text NOT NULL,
    task_pid varchar(32) NOT NULL,
    revision bigint NOT NULL,
    contract text NOT NULL,
    fire_at timestamptz,
    request_id uuid,
    actor text,
    request_digest text,
    accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK ((fire_at IS NOT NULL AND request_id IS NULL AND actor IS NULL AND request_digest IS NULL)
        OR (fire_at IS NULL AND request_id IS NOT NULL AND actor IS NOT NULL AND request_digest IS NOT NULL)),
    UNIQUE (domain_id,scope_key,task_pid,fire_at),
    UNIQUE (domain_id,scope_key,task_pid,request_id),
    UNIQUE (work_ref,domain_id,scope_key),
    FOREIGN KEY (task_pid,revision) REFERENCES public.ab_schedule_definition_change(task_pid,revision)
);

CREATE TABLE public.ab_schedule_work (
    work_ref uuid PRIMARY KEY,
    domain_id uuid NOT NULL,
    scope_key text NOT NULL,
    resource_key text NOT NULL,
    position_no bigint NOT NULL CHECK (position_no > 0),
    state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','RUNNING','UNKNOWN','SUCCEEDED','FAILED','CANCELLED')),
    UNIQUE (domain_id,scope_key,resource_key,position_no),
    FOREIGN KEY (domain_id,scope_key,resource_key) REFERENCES public.ab_schedule_group(domain_id,scope_key,resource_key),
    FOREIGN KEY (work_ref,domain_id,scope_key) REFERENCES public.ab_schedule_trigger(work_ref,domain_id,scope_key)
);
ALTER TABLE public.ab_schedule_trigger ADD FOREIGN KEY (work_ref)
    REFERENCES public.ab_schedule_work(work_ref) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.ab_schedule_omission (
    task_pid varchar(32) NOT NULL,
    revision bigint NOT NULL,
    start_at timestamptz NOT NULL,
    until_at timestamptz NOT NULL CHECK (until_at > start_at),
    reason text NOT NULL CHECK (reason IN ('SKIP','ONCE')),
    PRIMARY KEY (task_pid,revision,start_at),
    FOREIGN KEY (task_pid,revision) REFERENCES public.ab_schedule_definition_change(task_pid,revision)
);

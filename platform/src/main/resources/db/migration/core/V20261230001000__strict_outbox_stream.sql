-- Strict streams are opt-in and start empty. Never infer a tail from pre-upgrade rows.
CREATE TABLE public.ab_outbox_stream (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id bigint NOT NULL CHECK (tenant_id>0),
    source_namespace text NOT NULL CHECK (length(source_namespace)<=128),
    ordering_key text NOT NULL CHECK (length(ordering_key)<=269 AND ordering_key ~ '^ab-strict/v1/[A-Za-z0-9._:/-]+$'),
    sequence_mode text NOT NULL CHECK (sequence_mode IN ('LOCAL','UPSTREAM')),
    committed_tail bigint NOT NULL DEFAULT 0 CHECK (committed_tail>=0),
    delivered_through bigint NOT NULL DEFAULT 0 CHECK (delivered_through BETWEEN 0 AND committed_tail),
    UNIQUE(tenant_id,source_namespace,ordering_key)
);
ALTER TABLE public.ab_outbox ADD COLUMN strict_stream_id bigint REFERENCES public.ab_outbox_stream;
CREATE UNIQUE INDEX uq_outbox_strict_position ON public.ab_outbox(strict_stream_id,event_sequence)
    WHERE strict_stream_id IS NOT NULL;

-- Existing ordinary rows, including any old key using the new prefix, keep their original behavior.
CREATE FUNCTION public.ab_check_outbox_stream() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.strict_stream_id IS NULL THEN
            IF NEW.ordering_key LIKE 'ab-strict/v1/%' THEN
                RAISE EXCEPTION 'Reserved strict outbox key';
            END IF;
            RETURN NEW;
        END IF;
        IF NEW.status <> 'pending' OR NEW.schema_version IS DISTINCT FROM '1.0'
           OR NEW.event_source IS NULL OR NEW.event_sequence IS NULL THEN
            RAISE EXCEPTION 'Invalid strict envelope';
        END IF;
        UPDATE public.ab_outbox_stream SET committed_tail=NEW.event_sequence
        WHERE id=NEW.strict_stream_id AND tenant_id=NEW.tenant_id AND ordering_key=NEW.ordering_key
          AND source_namespace=CASE WHEN NEW.event_source LIKE 'open-platform/%/%'
              THEN split_part(NEW.event_source,'/',2) ELSE '' END
          AND committed_tail+1=NEW.event_sequence;
        IF NOT FOUND THEN RAISE EXCEPTION 'Strict outbox sequence gap'; END IF;
        RETURN NEW;
    END IF;
    IF OLD.strict_stream_id IS DISTINCT FROM NEW.strict_stream_id
       OR (OLD.ordering_key IS DISTINCT FROM NEW.ordering_key AND NEW.ordering_key LIKE 'ab-strict/v1/%') THEN
        RAISE EXCEPTION 'Cannot reassign outbox stream';
    END IF;
    IF OLD.strict_stream_id IS NULL THEN RETURN NEW; END IF;
    IF (NEW.tenant_id,NEW.event_id,NEW.ordering_key,NEW.event_sequence,NEW.event_source,
        NEW.event_type,NEW.schema_version,NEW.command_code,NEW.payload,NEW.headers,
        NEW.subject,NEW.occurred_at,NEW.correlation_id,NEW.causation_id)
       IS DISTINCT FROM
       (OLD.tenant_id,OLD.event_id,OLD.ordering_key,OLD.event_sequence,OLD.event_source,
        OLD.event_type,OLD.schema_version,OLD.command_code,OLD.payload,OLD.headers,
        OLD.subject,OLD.occurred_at,OLD.correlation_id,OLD.causation_id)
       OR OLD.status='delivered' THEN
        RAISE EXCEPTION 'Immutable strict envelope or terminal status';
    END IF;
    IF NEW.status='delivered' THEN
        IF OLD.status<>'processing' OR OLD.lease_token IS NULL OR OLD.lease_until IS NULL
           OR OLD.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'Strict delivery lease lost'; END IF;
        UPDATE public.ab_outbox_stream SET delivered_through=NEW.event_sequence
        WHERE id=NEW.strict_stream_id AND delivered_through+1=NEW.event_sequence;
        IF NOT FOUND OR OLD.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'Strict delivery head lost'; END IF;
    ELSIF NEW.status='processing' AND NOT EXISTS (
        SELECT FROM public.ab_outbox_stream WHERE id=NEW.strict_stream_id AND delivered_through+1=NEW.event_sequence
    ) THEN
        RAISE EXCEPTION 'Strict predecessor unsettled';
    END IF;
    RETURN NEW;
END $$;
-- AFTER INSERT avoids advancing the tail on ON CONFLICT DO NOTHING.
CREATE TRIGGER ab_outbox_stream_insert AFTER INSERT ON public.ab_outbox
    FOR EACH ROW WHEN (NEW.strict_stream_id IS NOT NULL OR NEW.ordering_key LIKE 'ab-strict/v1/%')
    EXECUTE FUNCTION public.ab_check_outbox_stream();
CREATE TRIGGER ab_outbox_stream_update AFTER UPDATE ON public.ab_outbox
    FOR EACH ROW WHEN (OLD.strict_stream_id IS NOT NULL OR NEW.strict_stream_id IS NOT NULL
        OR (OLD.ordering_key IS DISTINCT FROM NEW.ordering_key AND NEW.ordering_key LIKE 'ab-strict/v1/%'))
    EXECUTE FUNCTION public.ab_check_outbox_stream();

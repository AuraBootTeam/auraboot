-- A strict outbox writer need not have direct UPDATE on the shared stream ledger.
-- Only the two reviewed AFTER triggers on the real table may advance a stream.
CREATE OR REPLACE FUNCTION public.ab_check_outbox_stream() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_RELID <> 'public.ab_outbox'::regclass OR TG_WHEN <> 'AFTER' OR TG_LEVEL <> 'ROW'
       OR (TG_OP,TG_NAME) NOT IN (('INSERT','ab_outbox_stream_insert'),('UPDATE','ab_outbox_stream_update')) THEN
        RAISE EXCEPTION 'Unexpected strict stream trigger';
    END IF;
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
REVOKE ALL ON FUNCTION public.ab_check_outbox_stream() FROM PUBLIC;

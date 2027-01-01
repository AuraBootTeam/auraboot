-- Evidence only. An isolated record never authorizes advancing the subscription.
CREATE TABLE public.ab_receipt_quarantine (
    tenant_id bigint NOT NULL CHECK (tenant_id > 0),
    feed varchar(48) NOT NULL,
    topic varchar(128) NOT NULL,
    partition_id integer NOT NULL CHECK (partition_id >= 0),
    broker_offset bigint NOT NULL CHECK (broker_offset >= 0),
    stream_key varchar(96) NOT NULL,
    reason varchar(48) NOT NULL CHECK (reason IN ('UNSUPPORTED_VERSION','UNSUPPORTED_REQUIREMENT')),
    original_body bytea NOT NULL CHECK (octet_length(original_body) BETWEEN 1 AND 1048576),
    body_sha256 bytea NOT NULL CHECK (octet_length(body_sha256) = 32),
    isolated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, feed, topic, partition_id, broker_offset, stream_key, body_sha256)
);

-- Each decision is immutable and applies to a single environment and published revision.
CREATE TABLE ab_report_dataset_certification (
    tenant_id bigint NOT NULL,
    env_id bigint NOT NULL,
    code character varying(64) NOT NULL,
    revision integer NOT NULL,
    decision integer NOT NULL,
    reviewer bigint NOT NULL,
    certified boolean NOT NULL,
    steward character varying(80) NOT NULL,
    grain character varying(160) NOT NULL,
    data_as_of timestamp with time zone,
    freshness_hours integer NOT NULL,
    reviewed_at timestamp with time zone DEFAULT now() NOT NULL,
    PRIMARY KEY (tenant_id, env_id, code, revision, decision)
);

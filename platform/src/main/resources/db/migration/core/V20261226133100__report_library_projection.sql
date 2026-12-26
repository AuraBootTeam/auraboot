-- Only immutable facts are projected. Membership, current releases and expiry are read at request time.
CREATE FUNCTION ab_report_library_sources(body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind',src->>'kind','code',src->>'code','version',src->>'version')),'[]'::jsonb)
  FROM jsonb_path_query(body,'$.**.datasets[*].source') src
$$;
CREATE FUNCTION ab_report_library_period(body jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT NOT jsonb_exists(body,'panel') AND NOT jsonb_exists(body,'readerView') AND NOT jsonb_exists(body,'fill')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(body->'parameters') param
      WHERE param->>'input'='user' AND param->>'kind'='dateRange'
      AND NOT coalesce((param->>'readOnly')::boolean,false))
$$;
ALTER TABLE ab_report_publication
 ADD COLUMN library_sources jsonb GENERATED ALWAYS AS (ab_report_library_sources(dsl)) STORED,
 ADD COLUMN library_period boolean GENERATED ALWAYS AS (ab_report_library_period(dsl)) STORED,
 ADD COLUMN library_analysis boolean GENERATED ALWAYS AS (jsonb_exists(dsl,'readerView')) STORED,
 ADD COLUMN library_fill boolean GENERATED ALWAYS AS (jsonb_exists(dsl,'fill')) STORED;
CREATE INDEX ab_report_library_latest ON ab_report_publication(tenant_id,env_id,report_pid,generation DESC);

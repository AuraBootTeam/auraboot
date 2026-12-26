-- Report definitions are tenant scoped. Resolve live dataset revisions in the caller's environment.
CREATE FUNCTION ab_report_refs(body jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(jsonb_agg(DISTINCT pair ORDER BY pair),'[]'::jsonb)
  FROM (
    SELECT jsonb_build_array(coalesce(src->>'code','?'),coalesce(src->>'version','')) pair
    FROM jsonb_path_query(body,'$.**.source ? (@.kind == "shared")','{}',true) src
  ) x
$$;

ALTER TABLE ab_report ADD COLUMN expected_refs jsonb GENERATED ALWAYS AS (ab_report_refs(dsl)) STORED;
CREATE TABLE ab_report_source_ref (
  tenant_id bigint NOT NULL,
  report_pid varchar(26) NOT NULL,
  source_code text NOT NULL,
  source_version text NOT NULL,
  PRIMARY KEY(tenant_id,source_code,source_version,report_pid)
);
CREATE INDEX ab_report_ref_owner ON ab_report_source_ref(tenant_id,report_pid);

CREATE FUNCTION ab_report_sync_refs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM ab_report_source_ref WHERE tenant_id=OLD.tenant_id AND report_pid=OLD.pid;
  END IF;
  IF TG_OP <> 'DELETE' AND NOT NEW.deleted_flag THEN
    INSERT INTO ab_report_source_ref
      SELECT NEW.tenant_id,NEW.pid,pair->>0,pair->>1 FROM jsonb_array_elements(NEW.expected_refs) pair;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER ab_report_sync_refs AFTER INSERT OR DELETE OR UPDATE OF dsl,deleted_flag,pid,tenant_id
ON ab_report FOR EACH ROW EXECUTE FUNCTION ab_report_sync_refs();
INSERT INTO ab_report_source_ref
 SELECT tenant_id,pid,pair->>0,pair->>1 FROM ab_report CROSS JOIN LATERAL jsonb_array_elements(expected_refs) pair
 WHERE NOT deleted_flag;

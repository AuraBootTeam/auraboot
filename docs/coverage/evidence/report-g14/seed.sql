-- Disposable review snapshots only. Never change existing business definitions.
BEGIN;
DO $$ BEGIN
  IF current_database() NOT IN ('rpt_g14_history_oss','rpt_g14_history_enterprise') THEN
    RAISE EXCEPTION 'Wrong database';
  END IF;
END $$;
CREATE TEMP TABLE fixture ON COMMIT DROP AS
 SELECT p.* FROM ab_report_publication p
 WHERE (tenant_id,env_id)=(SELECT tenant_id,env_id FROM ab_report_publication GROUP BY 1,2 ORDER BY count(*) DESC LIMIT 1)
 AND action='PUBLISH' AND audience IS NULL AND pg_column_size(dsl)<3000 ORDER BY created_at LIMIT 1;
INSERT INTO ab_report(id,pid,tenant_id,code,title,profile,dsl,status,version,created_by,created_at,updated_by,updated_at,deleted_flag)
SELECT -8800000-i,'G14'||lpad(i::text,23,'0'),tenant_id,'g14_'||i,'G14 / '||lpad((i/5)::text,4,'0'),
 'paged-media',dsl||jsonb_build_object('probe',jsonb_build_object('source',jsonb_build_object(
 'kind','shared','code','g14_missing','version',1))),'active',1,actor_id,now()-interval '120 days',actor_id,now(),false
 FROM fixture CROSS JOIN generate_series(1,2500) i;
INSERT INTO ab_report_publication(tenant_id,env_id,report_pid,generation,action,revision,actor_id,title,dsl,digest,source_stamp,created_at)
SELECT f.tenant_id,f.env_id,h.pid,1,'PUBLISH',1,f.actor_id,h.title,f.dsl,f.digest,f.source_stamp,now()
 FROM fixture f JOIN ab_report h ON h.tenant_id=f.tenant_id AND h.id BETWEEN -8802050 AND -8800001;
DO $$ BEGIN
  IF (SELECT count(*) FROM ab_report_source_ref WHERE source_code='g14_missing')<>2500 THEN
    RAISE EXCEPTION 'Missing dependencies';
  END IF;
END $$;
COMMIT;
ANALYZE ab_report;
ANALYZE ab_report_source_ref;
ANALYZE ab_report_publication;

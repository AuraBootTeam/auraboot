package com.auraboot.framework.bi.report.runtime;

import com.fasterxml.jackson.databind.JsonNode;

import org.springframework.jdbc.core.JdbcTemplate;

/** A single statement snapshot. Draft and live paths never join across stages. */
final class ReportImpact {
    private ReportImpact() {}

    static JsonNode read(JdbcTemplate db, RunSecurity security, long tenant, long env, String pid) {
        return security.parse(db.queryForObject(SQL, String.class, tenant, env, pid), JsonNode.class);
    }

    // UNION on (pid,stage) terminates cycles. Count each reachable consumer once even
    // when it is reached by several paths. Only the displayed edges are capped.
    private static final String SQL =
            """
with recursive scope as (select ?::bigint tenant,?::bigint environment,?::text root),
reports as materialized (
    select pid,code,title,dsl from ab_report,scope where tenant_id=tenant and not deleted_flag
), latest as (
    select distinct on (report_pid) report_pid,title,dsl,action
    from ab_report_publication,scope where tenant_id=tenant and env_id=environment
    order by report_pid,generation desc
), docs as (
    select pid,title,dsl,'draft' stage from reports
    union all
    select report_pid,l.title,l.dsl,'published' from latest l join reports on reports.pid=l.report_pid
    where action<>'WITHDRAW'
), sheets as (
    select pid,title,stage,layout
    from docs cross join lateral (
        select dsl->'layout' layout
        union all select jsonb_path_query(dsl,'$.layout.tabs[*].layout')
    ) s
), links as materialized (
    select distinct r.pid source,s.pid target,r.title upstream,s.title downstream,s.stage,link.kind
    from sheets s cross join lateral (
        select 'child' kind, jsonb_path_query(s.layout,
            '$.cells[*].content ? (@.kind == "subreport").reportCode') #>> '{}' ref
    ) link join reports r on r.code=link.ref
    union
    select r.pid,s.pid,r.title,s.title,s.stage,'jump'
    from sheets s join reports r on r.pid=s.layout #>> '{analysis,jump,pid}'
), affected(pid,stage) as (
    select root,unnest(array['draft','published']) from scope
    union
    select l.target,l.stage from affected a join links l on l.source=a.pid and l.stage=a.stage
), visible as (
    select l.*,source=root direct from links l join affected a on a.pid=l.source and a.stage=l.stage
    cross join scope
    order by direct desc,l.stage desc,l.source,l.target,l.kind limit 201
)
, live as (select pid from affected where stage='published'),
embeds as (
    select distinct p.pid
    from ab_page_schema p cross join scope
    cross join lateral jsonb_path_query(p.blocks,
        '$.** ? (@.blockType == "report-embed").props.reportPid', '{}'::jsonb,true) ref
    join live on live.pid=ref #>> '{}'
    where p.tenant_id=tenant and p.env_id=environment and p.is_current
      and p.status='published' and not p.deleted_flag
)
select jsonb_build_object(
    'edges',coalesce((select jsonb_agg(e) from (
        select * from visible order by direct desc,stage desc,source,target,kind limit 200
    ) e),'[]'::jsonb),
    'truncated',(select count(*)>200 from visible),
    'pages',(select count(*) from embeds),
    'subscriptions',(select count(*) from ab_report_subscription s,scope
        where s.tenant_id=tenant and s.env_id=environment and not paused and s.report_pid in (select pid from live)),
    'jobs',(select count(*) from ab_report_job j join ab_report_run r
        on r.tenant_id=j.tenant_id and r.id=j.run_id cross join scope
        where r.tenant_id=tenant and r.env_id=environment and r.report_pid in (select pid from live)
        and j.state in ('QUEUED','RUNNING','WAIT_RETRY')),
    'entries',(select count(*) from ab_report_entry e,scope
        where e.tenant_id=tenant and e.env_id=environment and e.report_pid in (select pid from live)
        and e.state in ('DRAFT','PENDING','REJECTED'))
)::text
""";
}

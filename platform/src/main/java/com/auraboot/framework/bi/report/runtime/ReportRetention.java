package com.auraboot.framework.bi.report.runtime;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;

@Component
public class ReportRetention {
    private final JdbcTemplate db;
    private final int hours, days, batch;
    private final boolean dryRun;

    public ReportRetention(
            JdbcTemplate db,
            @Value("${report.retention.hours:24}") int hours,
            @Value("${report.retention.audit-days:7}") int days,
            @Value("${report.retention.batch-size:100}") int batch,
            @Value("${report.retention.dry-run:false}") boolean dryRun) {
        if (hours < 1 || hours > 8760 || days < 1 || days > 3650 || batch < 1 || batch > 1000)
            throw new IllegalArgumentException("Invalid report retention settings");
        this.db = db;
        this.hours = hours;
        this.days = days;
        this.batch = batch;
        this.dryRun = dryRun;
    }

    // One snapshot. The portal supplies both coordinates from the authenticated manager.
    Map<String, Object> inventory(long tenant, long env) {
        return db.queryForMap(
                """
with scope as (select ?::bigint tenant_id, ?::bigint env_id),
runs as (select r.id,r.tenant_id,r.revoked,r.expires_at,r.checkpoint is not null sealed
         from ab_report_run r join scope using(tenant_id,env_id))
select ?::int hours, ?::int audit_days, ?::boolean dry_run, ?::int batch_size,
(select count(*) from ab_report_publication join scope using(tenant_id,env_id)) publications,
(select count(*) from ab_report_dataset_revision join scope using(tenant_id,env_id)) datasets,
(select count(*) from runs) runs,
(select count(*) from runs where sealed) seals,
(select count(*) from runs where not revoked and expires_at<=now()) due,
(select count(*) from runs where revoked and expires_at<=now()-?*interval '1 day') purge,
count(j.id) jobs,count(d.job_id) receipts,count(j.artifact) files,
coalesce(sum(j.byte_count) filter(where j.artifact is not null),0) file_bytes,
coalesce(sum(j.byte_count) filter(where j.artifact is not null and r.expires_at<=now()),0) due_bytes
from runs r join ab_report_job j on j.tenant_id=r.tenant_id and j.run_id=r.id
left join ab_report_dispatch d on d.tenant_id=j.tenant_id and d.job_id=j.id
""",
                tenant,
                env,
                hours,
                days,
                dryRun,
                batch,
                days);
    }

    // Expiration checks at read time remain mandatory even in dry-run mode.
    @Scheduled(fixedDelayString = "${report.retention.poll-ms:60000}", initialDelay = 30000)
    @Transactional
    public void expire() {
        if (dryRun) return;
        // Only previously scrubbed rows qualify. Existing FKs cascade to attempts and receipts.
        db.update(
                """
with old as (select tenant_id,id from ab_report_run where revoked and expires_at<=now()-?*interval '1 day'
order by expires_at,tenant_id,id limit ? for update skip locked)
delete from ab_report_run r using old where r.tenant_id=old.tenant_id and r.id=old.id
""",
                days,
                batch);
        db.update(
                """
with due as (select tenant_id,id from ab_report_run where expires_at<=now() and not revoked
order by expires_at,tenant_id,id limit ? for update skip locked),
scrubbed as (update ab_report_run r set revoked=true,request_body='',checkpoint=null
from due where r.tenant_id=due.tenant_id and r.id=due.id returning r.tenant_id,r.id),
jobs as (update ab_report_job j set artifact=null,lease_until=null,
state=case when finished_at is null then 'FAILED' else state end,finished_at=coalesce(finished_at,now())
from scrubbed r where j.tenant_id=r.tenant_id and j.run_id=r.id returning j.tenant_id,j.id),
closed as (update ab_report_attempt a set ended_at=now(),outcome='EXPIRED'
from jobs j where a.tenant_id=j.tenant_id and a.job_id=j.id and a.ended_at is null)
update ab_report_dispatch d set state='DENIED' from jobs j where d.tenant_id=j.tenant_id and d.job_id=j.id
and d.state in ('QUEUED','RETRY','SENDING')
""",
                batch);
        db.update(
                """
with inactive as (select tenant_id,id from ab_report_subscription where next_at is null and request_body<>''
order by created_at limit ? for update skip locked)
update ab_report_subscription s set request_body='' from inactive i where s.tenant_id=i.tenant_id and s.id=i.id
""",
                batch);
        db.update(
                """
with unused as (select tenant_id,id from ab_report_subscription s where next_at is null
and created_at<now()-?*interval '1 day'-?*interval '1 hour'
and not exists(select 1 from ab_report_job j where j.tenant_id=s.tenant_id and j.subscription_id=s.id)
order by created_at limit ? for update skip locked)
delete from ab_report_subscription s using unused u where s.tenant_id=u.tenant_id and s.id=u.id
""",
                days,
                hours,
                batch);
    }
}

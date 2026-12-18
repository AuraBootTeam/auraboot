package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportStatistics {
    private final JdbcTemplate db;

    public Map<String, Object> runs(String pid) {
        var a = actor();
        return db.queryForMap(
                """
select count(*) jobs,
count(*) filter(where j.finished_at is null) pending,
count(*) filter(where j.state='FAILED') failures,
count(*) filter(where j.finished_at-j.created_at>interval '6 seconds') slow,
coalesce(round((percentile_cont(0.95) within group(order by extract(epoch from j.finished_at-j.created_at))*1000)::numeric),0) p95,
coalesce(sum(j.byte_count),0) bytes,
(select count(*) from ab_report_reuse u join ab_report_run v on u.tenant_id=v.tenant_id and u.run_id=v.id
where u.tenant_id=? and u.env_id=? and u.member_id=? and u.user_id=? and v.report_pid=? and u.created_at>now()-interval '24 hours') hits
from ab_report_run r join ab_report_job j on r.tenant_id=j.tenant_id and r.id=j.run_id
where r.tenant_id=? and r.env_id=? and r.member_id=? and r.user_id=? and r.report_pid=? and j.created_at>now()-interval '24 hours'
""",
                a.tenantId(),
                env(a),
                a.memberId(),
                a.userId(),
                pid,
                a.tenantId(),
                env(a),
                a.memberId(),
                a.userId(),
                pid);
    }

    public Map<String, Object> operations() {
        var a = actor();
        return Map.of(
                "active",
                db.queryForObject(
                        "select count(*) from ab_report_job where tenant_id=? and finished_at is"
                            + " null",
                        Integer.class,
                        a.tenantId()),
                "running",
                db.queryForObject(
                        "select count(*) from ab_report_job where tenant_id=? and state='RUNNING'"
                            + " and lease_until>now()",
                        Integer.class,
                        a.tenantId()),
                "slow",
                db.queryForList(
                        """
select h.title,j.format,j.state,j.created_at,round(1000*extract(epoch from coalesce(j.finished_at,now())-j.created_at)) duration
from ab_report_run r join ab_report_job j on r.tenant_id=j.tenant_id and r.id=j.run_id
join ab_report h on h.tenant_id=r.tenant_id and h.pid=r.report_pid and not h.deleted_flag
where r.tenant_id=? and r.env_id=? and j.created_at>now()-interval '24 hours'
and coalesce(j.finished_at,now())-j.created_at>interval '6 seconds'
order by duration desc limit 25
""",
                        a.tenantId(),
                        env(a)),
                "partitions",
                db.queryForList(
                        """
select state,count(*) total,coalesce(sum(octet_length(checkpoint)),0) bytes,
sum(greatest(0,attempt-1)) retries,min(expires_at) expiry
from ab_report_exchange where tenant_id=? and env_id=? and owner_id=? and expires_at>now()
group by state order by state
""",
                        a.tenantId(),
                        env(a),
                        a.userId()),
                "errors",
                db.queryForList(
                        """
select id,error_code,created_at,attempt from ab_report_exchange where tenant_id=? and env_id=? and owner_id=? and state='FAILED' and expires_at>now()
order by created_at desc limit 20
""",
                        a.tenantId(),
                        env(a),
                        a.userId()));
    }

    public boolean discardFailure(UUID id) {
        var a = actor();
        require(
                db.update(
                                "delete from ab_report_exchange where tenant_id=? and env_id=? and"
                                    + " owner_id=? and state='FAILED' and id=?",
                                a.tenantId(),
                                env(a),
                                a.userId(),
                                id)
                        == 1,
                404,
                "NO_FAILURE");
        return true;
    }
}

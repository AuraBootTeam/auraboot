package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportJobQueue {
    private final JdbcTemplate db;
    private final RunLedger ledger;
    private final TransactionTemplate tx;

    @Schema(name = "ReportActiveJob")
    public record ActiveJob(
            UUID id,
            String title,
            String format,
            String state,
            int fence,
            Instant createdAt,
            boolean scheduled,
            boolean retryable) {}

    @Schema(name = "ReportJobSelection")
    public record Selection(UUID id, String state, Integer fence) {}

    @Schema(name = "ReportJobBatch")
    public record Batch(String action, List<Selection> jobs) {}

    @Schema(name = "ReportJobOutcome")
    public record JobOutcome(UUID id, String result) {}

    private static final String ACTIVE =
            """
 from ab_report_run r join ab_report_job j on j.tenant_id=r.tenant_id and j.run_id=r.id
 where r.tenant_id=? and r.env_id=? and not r.revoked and r.expires_at>clock_timestamp()
 and j.finished_at is null and j.state in ('QUEUED','RUNNING','WAIT_RETRY')
""";

    public List<ActiveJob> active() {
        var a = actor();
        return db.query(
                """
select j.id, (select h.title from ab_report h where h.tenant_id=r.tenant_id
 and h.pid=r.report_pid and not h.deleted_flag), j.format,j.state,j.fence,j.created_at,
 j.subscription_id is not null,j.state='WAIT_RETRY' and j.failure='TRANSIENT' and j.fence<3
"""
                        + ACTIVE
                        + " order by j.created_at,j.id limit 32",
                (r, i) ->
                        new ActiveJob(
                                r.getObject(1, UUID.class),
                                r.getString(2),
                                r.getString(3),
                                r.getString(4),
                                r.getInt(5),
                                r.getTimestamp(6).toInstant(),
                                r.getBoolean(7),
                                r.getBoolean(8)),
                a.tenantId(),
                env(a));
    }

    public List<JobOutcome> apply(Batch request) {
        require(
                request != null
                        && ("CANCEL".equals(request.action()) || "RETRY".equals(request.action()))
                        && request.jobs() != null
                        && !request.jobs().isEmpty()
                        && request.jobs().size() <= 32,
                422,
                "QUEUE_BATCH");
        var ids = new HashSet<UUID>();
        for (var j : request.jobs())
            require(
                    j != null
                            && j.id() != null
                            && ids.add(j.id())
                            && j.fence() != null
                            && j.fence() >= 0
                            && j.state() != null
                            && Set.of("QUEUED", "RUNNING", "WAIT_RETRY").contains(j.state()),
                    422,
                    "QUEUE_SELECTION");
        var results = new ArrayList<JobOutcome>();
        for (var j : request.jobs()) {
            try {
                // One transaction per job, including the audit event.
                tx.executeWithoutResult(s -> change(j, request.action()));
                results.add(new JobOutcome(j.id(), "APPLIED"));
            } catch (Problem ex) {
                if (ex.status != 409) throw ex;
                results.add(new JobOutcome(j.id(), "CHANGED"));
            }
        }
        return results;
    }

    private void change(Selection j, String action) {
        var a = actor();
        var rows =
                db.queryForList(
                        "select r.id,r.report_pid "
                                + ACTIVE
                                + " and j.id=? and j.state=? and j.fence=? for update of r",
                        a.tenantId(),
                        env(a),
                        j.id(),
                        j.state(),
                        j.fence());
        require(rows.size() == 1, 409, "JOB_CHANGED");
        var run = rows.getFirst();
        if ("CANCEL".equals(action)) {
            ledger.cancelActive((UUID) run.get("id"), j.id(), j.fence(), j.state());
        } else {
            require(
                    "WAIT_RETRY".equals(j.state())
                            && db.update(
                                            """
update ab_report_job set state='QUEUED',stage='QUEUE',ready_at=now()
where tenant_id=? and id=? and state='WAIT_RETRY' and failure='TRANSIENT'
and fence=? and fence<3 and finished_at is null
""",
                                            a.tenantId(),
                                            j.id(),
                                            j.fence())
                                    == 1,
                    409,
                    "JOB_CHANGED");
        }
        db.update(
                """
insert into ab_report_directory_event(tenant_id,env_id,member_id,action,report_pid,detail)
values(?,?,?,?,?,jsonb_build_object('job',?::uuid,'state',?::text,'fence',?::int))
""",
                a.tenantId(),
                env(a),
                a.memberId(),
                "QUEUE_" + action,
                run.get("report_pid"),
                j.id(),
                j.state(),
                j.fence());
    }
}

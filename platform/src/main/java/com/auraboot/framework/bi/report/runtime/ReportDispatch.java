package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.application.tenant.MetaContext;

import lombok.RequiredArgsConstructor;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ReportDispatch {
    private final java.util.concurrent.atomic.AtomicLong lastTenant =
            new java.util.concurrent.atomic.AtomicLong(Long.MIN_VALUE);
    private final JdbcTemplate db;
    private final RunSecurity security;
    private final RunLedger ledger;

    @Value("${report.delivery.url:}")
    private String url;

    @Value("${report.delivery.token:}")
    private String token;

    private final HttpClient client =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(3))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

    static boolean enabled(String target, String auth) {
        try {
            var uri = URI.create(target);
            return uri.getHost() != null
                    && uri.getUserInfo() == null
                    && uri.getQuery() == null
                    && uri.getFragment() == null
                    && ("https".equals(uri.getScheme()) && !auth.isBlank()
                            || "http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost()));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    public Map<String, Object> options(String pid) {
        var a = actor();
        var entries =
                db.queryForList(
                        """
select d.job_id,d.state,d.attempts,d.channel,d.accepted_at,d.next_at
from ab_report_dispatch d join ab_report_job j on d.job_id=j.id and d.tenant_id=j.tenant_id
join ab_report_run r on r.id=j.run_id and r.tenant_id=j.tenant_id
where r.tenant_id=? and r.env_id=? and r.member_id=? and r.user_id=? and r.report_pid=?
order by j.created_at desc limit 50
""",
                        a.tenantId(),
                        env(a),
                        a.memberId(),
                        a.userId(),
                        pid);
        return Map.of(
                "available",
                enabled(url, token),
                "departments",
                ReportDirectory.subjects(db, "department"),
                "entries",
                entries);
    }

    public void validate(Schedule s) {
        if (s.channel() != null && !"INBOX".equals(s.channel())) {
            require(
                    Set.of("EMAIL", "WECOM").contains(s.channel())
                            && s.input() != null
                            && s.input().publication() != null,
                    422,
                    "DELIVERY_CHANNEL");
            require(enabled(url, token), 503, "NO_DELIVERY_PROVIDER");
        }
        if (s.department() != null)
            require(
                    ReportDirectory.subjects(db, "department").contains(s.department()),
                    403,
                    "DEPARTMENT");
    }

    @Scheduled(fixedDelayString = "${report.delivery.poll-ms:2000}", initialDelay = 7000)
    public void deliver() {
        if (!enabled(url, token)) return;
        var jobs =
                db.queryForList(
                        """
with due as (select tenant_id,job_id from ab_report_dispatch where state in ('QUEUED','SENDING','RETRY') and next_at<=now()
order by tenant_id<=?,tenant_id,next_at,job_id limit 1 for update skip locked)
update ab_report_dispatch d set attempts=attempts+1,state='SENDING',next_at=now()+interval '60 seconds'
from due where d.tenant_id=due.tenant_id and d.job_id=due.job_id
returning d.tenant_id,d.job_id,d.channel,d.attempts
""",
                        lastTenant.get());
        if (jobs.isEmpty()) return;
        var entry = jobs.getFirst();
        var tenant = (long) entry.get("tenant_id");
        lastTenant.set(tenant);
        var job = (UUID) entry.get("job_id");
        var tries = (int) entry.get("attempts");
        String state = "FAILED";
        if (tries <= 4) {
            try {
                var row =
                        db.queryForMap(
                                """
select r.request_body,r.id,r.report_pid,r.member_id,r.user_id,r.env_id,m.pid recipient,s.department,s.paused
from ab_report_job j join ab_report_run r on j.run_id=r.id and j.tenant_id=r.tenant_id
join ab_report_subscription s on s.tenant_id=r.tenant_id and s.id=j.subscription_id
join ab_tenant_member m on m.id=r.member_id and m.tenant_id=r.tenant_id
where j.tenant_id=? and j.id=? and j.state='SUCCEEDED'
""",
                                tenant,
                                job);
                require(!Boolean.TRUE.equals(row.get("paused")), 403, "PAUSED");
                var input =
                        security.parse(
                                security.open(
                                        tenant,
                                        (UUID) row.get("id"),
                                        "input",
                                        (String) row.get("request_body")),
                                Envelope.class);
                var a = input.actor();
                require(
                        a.tenantId() == tenant
                                && a.userId().equals(row.get("user_id"))
                                && a.memberId().equals(row.get("member_id"))
                                && env(a) == (long) row.get("env_id"),
                        403,
                        "RECIPIENT");
                MetaContext.runWithSnapshot(
                        a,
                        () -> {
                            ledger.access(ledger.status(job), true);
                            if (row.get("department") != null)
                                require(
                                        ReportDirectory.subjects(db, "department")
                                                .contains(row.get("department")),
                                        403,
                                        "DEPARTMENT");
                        });
                var notice =
                        Map.of(
                                "event",
                                job,
                                "channel",
                                entry.get("channel"),
                                "tenant",
                                Long.toString(tenant),
                                "environment",
                                Long.toString(env(a)),
                                "recipient",
                                row.get("recipient"),
                                "department",
                                Objects.toString(row.get("department"), ""),
                                "path",
                                "/reports/view/" + row.get("report_pid") + "?jobs=1");
                var builder =
                        HttpRequest.newBuilder(URI.create(url))
                                .timeout(Duration.ofSeconds(5))
                                .header("Content-Type", "application/json")
                                .header("Idempotency-Key", job.toString());
                if (!token.isBlank()) builder.header("Authorization", "Bearer " + token);
                var response =
                        client.send(
                                builder.POST(
                                                HttpRequest.BodyPublishers.ofString(
                                                        security.encode(notice)))
                                        .build(),
                                HttpResponse.BodyHandlers.discarding());
                int status = response.statusCode();
                if (status == 200 || status == 202 || status == 204
                        || (status == 409 && response.headers().firstValue("Idempotency-Key")
                                .filter(job.toString()::equals).isPresent()
                                && response.headers().firstValue("Delivery-Receipt")
                                        .filter("accepted"::equals).isPresent())) state = "ACCEPTED";
                else if (tries < 3 && (status == 408 || status == 429 || status >= 500)) state = "RETRY";
            } catch (Problem e) {
                state = "DENIED";
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                state = tries < 3 ? "RETRY" : "FAILED";
            } catch (Exception e) {
                state = tries < 3 ? "RETRY" : "FAILED";
            }
        }
        db.update(
                "update ab_report_dispatch set state=?,next_at=now()+?*interval '2"
                    + " seconds',accepted_at=case when ?='ACCEPTED' then now() end where"
                    + " tenant_id=? and job_id=? and attempts=? and state='SENDING'",
                state,
                tries,
                state,
                tenant,
                job,
                tries);
    }
}

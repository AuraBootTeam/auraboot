package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.rbac.service.UserRoleService;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Set;

/** One short transaction holds the claim. No LLM call, session token, or system principal. */
@Component
@RequiredArgsConstructor
@Slf4j
class ObservationWorker {
    private final JdbcTemplate db;
    private final PlatformTransactionManager manager;
    private final ObservationService observations;
    private final ObservationStore store;
    private final AnalysisActions actions;
    private final UserRoleService roles;

    record Claim(String id, long tenant, long user, long member, Long env, int revision, boolean watch) {}

    // Interleave tenants before limiting the batch. Keep each tenant's oldest work first.
    static final String DUE = """
            SELECT pid,tenant_id,user_id,member_id,env_id,revision,kind FROM (
                SELECT pid,tenant_id,user_id,member_id,env_id,revision,kind,due_at,
                       row_number() OVER (PARTITION BY tenant_id ORDER BY due_at,pid) AS turn
                FROM ab_agent_analysis_monitor
                WHERE due_at<=now() AND state IN ('active','queued')
            ) pending ORDER BY turn,due_at,pid LIMIT 8
            """;

    @Scheduled(fixedDelayString = "${agent.observation.poll-ms:5000}", initialDelay = 10000)
    void poll() {
        var due =
                db.query(
                        DUE,
                        (r, i) ->
                                new Claim(
                                        r.getString(1),
                                        r.getLong(2),
                                        r.getLong(3),
                                        r.getLong(4),
                                        r.getObject(5, Long.class),
                                        r.getInt(6),
                                        "watch".equals(r.getString(7))));
        for (var claim : due) {
            try {
                for (int attempt = 1; ; attempt++) {
                    try {
                        MetaContext.runWithSnapshot(null, () -> execute(claim));
                        break;
                    } catch (RuntimeException failure) {
                        if (!claim.watch() || !ObservationRetry.aborted(failure)) throw failure;
                        if (!ObservationRetry.backoff(attempt)) {
                            log.info("Contended observation deferred: {}", claim.id());
                            break;
                        }
                    }
                }
            } catch (com.auraboot.framework.meta.exception.NamedQueryRateLimitException limited) {
                // The row transaction rolled back. Leave the original budget and revision intact.
                db.update(
                        """
                    UPDATE ab_agent_analysis_monitor SET due_at=now()+interval '1 minute'
                    WHERE pid=? AND revision=? AND state IN ('active','queued')
                    """,
                        claim.id(),
                        claim.revision());
            } catch (org.springframework.dao.TransientDataAccessException retry) {
                log.info("Observation transaction deferred: {}", claim.id());
            } catch (RuntimeException denied) {
                log.warn(
                        "Observation stopped: {} ({})",
                        claim.id(),
                        denied.getClass().getSimpleName());
                db.update(
                        """
                    UPDATE ab_agent_analysis_monitor SET state='blocked',due_at=NULL,revision=revision+1
                    WHERE pid=? AND revision=? AND state IN ('active','queued')
                    """,
                        claim.id(),
                        claim.revision());
            }
        }
    }

    private void execute(Claim claim) {
        var tx = new TransactionTemplate(manager);
        tx.setTimeout(30);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_SERIALIZABLE);
        tx.executeWithoutResult(
                status -> {
                    var locked =
                            db.queryForList(
                                    """
                SELECT pid FROM ab_agent_analysis_monitor WHERE pid=? AND revision=? AND due_at<=now()
                AND state IN ('active','queued') FOR UPDATE SKIP LOCKED
                """,
                                    String.class,
                                    claim.id(),
                                    claim.revision());
                    if (locked.isEmpty()) return;
                    var user =
                            db.queryForMap(
                                    """
                SELECT u.pid,u.user_name FROM ab_user u JOIN ab_tenant_member m ON m.user_id=u.id
                JOIN ab_tenant t ON t.id=m.tenant_id
                WHERE t.id=? AND u.id=? AND m.id=? AND t.status='active' AND m.status='active'
                AND NOT t.deleted_flag AND NOT m.deleted_flag AND NOT u.deleted_flag
                AND u.is_enabled AND u.is_account_non_locked AND u.is_account_non_expired AND u.is_credentials_non_expired
                """,
                                    claim.tenant(),
                                    claim.user(),
                                    claim.member());
                    var pid = (String) user.get("pid");
                    var name = (String) user.get("user_name");
                    MetaContext.setContext(claim.tenant(), claim.user(), pid, name);
                    MetaContext.setMemberId(claim.member());
                    MetaContext.setEnvironmentId(claim.env());
                    var current =
                            Set.copyOf(
                                    roles.getRoleIdsByMemberIdAndTenantId(
                                            claim.member(), claim.tenant()));
                    if (current.isEmpty()) throw unavailable();
                    MetaContext.setContext(claim.tenant(), claim.user(), pid, name, current);
                    var job = store.get(claim.id(), false);
                    if (job == null) throw unavailable();
                    if (!job.live()) {
                        db.update(
                                "UPDATE ab_agent_analysis_monitor SET"
                                        + " state='expired',due_at=NULL,revision=revision+1 WHERE"
                                        + " pid=?",
                                job.id());
                    } else if (job.watch()) observations.scan(job);
                    else actions.advance(job.id());
                });
    }
}

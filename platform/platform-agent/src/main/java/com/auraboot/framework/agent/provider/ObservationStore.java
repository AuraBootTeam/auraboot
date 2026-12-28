package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;
import static com.auraboot.framework.application.tenant.MetaContext.*;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.*;

/**
 * Only the worker can look up a principal by ID. All user operations include the full owner key.
 */
@Component
@RequiredArgsConstructor
class ObservationStore {
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final AnalysisHistory history;

    record Case(
            String pid,
            String label,
            long since,
            String status,
            int reminders,
            long notified,
            RepairObservation.Group group,
            Set<String> baseline) {
        Case(String pid, String label, long since, String status, int reminders, long notified) {
            this(pid, label, since, status, reminders, notified, null, null);
        }
    }

    record Job(
            String id,
            String kind,
            String parent,
            String state,
            int revision,
            int cadence,
            int remaining,
            Instant checked,
            Instant due,
            Instant expires,
            AnalysisHistory.Snapshot source,
            List<Case> cases,
            Set<Long> roles) {
        boolean watch() {
            return kind.equals("watch");
        }

        boolean reviewable() {
            return live() && Set.of("active", "exhausted").contains(state);
        }

        boolean live() {
            return Instant.now().isBefore(expires)
                    && !Set.of("cancelled", "expired").contains(state);
        }
    }

    String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException invalid) {
            throw unavailable();
        }
    }

    private Job row(ResultSet r, int index) throws SQLException {
        try {
            return new Job(
                    r.getString("pid"),
                    r.getString("kind"),
                    r.getString("parent_pid"),
                    r.getString("state"),
                    r.getInt("revision"),
                    r.getInt("cadence"),
                    r.getInt("remaining"),
                    instant(r, "checked_at"),
                    instant(r, "due_at"),
                    instant(r, "expires_at"),
                    json.readValue(r.getString("source"), AnalysisHistory.Snapshot.class),
                    json.readValue(r.getString("cases"), new TypeReference<List<Case>>() {}),
                    json.readValue(r.getString("role_ids"), new TypeReference<Set<Long>>() {}));
        } catch (JsonProcessingException invalid) {
            throw unavailable();
        }
    }

    private static Instant instant(ResultSet r, String key) throws SQLException {
        var stamp = r.getTimestamp(key);
        return stamp == null ? null : stamp.toInstant();
    }

    private static final String OWN =
            """
        WHERE tenant_id=? AND user_id=? AND member_id=? AND env_id IS NOT DISTINCT FROM ?
        """;

    List<Job> list(boolean alerts) {
        if (delegatedSession()) return List.of();
        return db.query(
                "SELECT * FROM ab_agent_analysis_monitor "
                        + OWN
                        + (alerts
                                ? "AND kind='watch' AND state='active' AND expires_at>now() AND"
                                        + " cases <> '[]'::jsonb "
                                : "")
                        + "ORDER BY (kind='watch' AND state IN ('active','paused','blocked')) DESC,"
                        + " (state IN ('active','queued','blocked','paused')) DESC, created_at DESC"
                        + " LIMIT 50",
                this::row,
                getCurrentTenantId(),
                getCurrentUserId(),
                getCurrentMemberId(),
                getCurrentEnvironmentId());
    }

    Job get(String id, boolean lock) {
        if (delegatedSession()) return null;
        var rows =
                db.query(
                        "SELECT * FROM ab_agent_analysis_monitor "
                                + OWN
                                + "AND pid=?"
                                + (lock ? " FOR UPDATE" : ""),
                        this::row,
                        getCurrentTenantId(),
                        getCurrentUserId(),
                        getCurrentMemberId(),
                        getCurrentEnvironmentId(),
                        id);
        return rows.isEmpty() ? null : rows.getFirst();
    }

    void validate(Job job) {
        if (delegatedSession()) throw unavailable();
        var source = job.source();
        if (!job.roles().equals(getCurrentRoleIds())
                || !source.versions().equals(history.versions(source.versions().keySet())))
            throw unavailable();
    }

    void requireLive(Job job) {
        validate(job);
        if (!job.live() || "blocked".equals(job.state())) throw unavailable();
        if (job.parent() != null) {
            Job parent = get(job.parent(), true);
            if (parent == null || !parent.reviewable()) throw unavailable();
            validate(parent);
        }
    }

    boolean delegatedSession() {
        var context = getSessionContext();
        return context != null
                && (context.impersonation()
                        || context.actorPartyId() != null
                        || context.partyMembershipId() != null);
    }

    boolean save(
            AnalysisHistory.Snapshot source,
            String parent,
            String scopeKey,
            int cadence,
            int budget) {
        if (delegatedSession()) throw unavailable();
        boolean watch = cadence > 0;
        return db.update(
                        """
            INSERT INTO ab_agent_analysis_monitor(pid,tenant_id,user_id,member_id,env_id,role_ids,kind,parent_pid,
                scope_key,source,state,cadence,remaining,due_at,expires_at)
            VALUES (?,?,?,?,?,?::jsonb,?,?,?,?::jsonb,?,?,?,CASE WHEN ? THEN now() END,now()+interval '30 days')
            ON CONFLICT DO NOTHING
            """,
                        source.id(),
                        getCurrentTenantId(),
                        getCurrentUserId(),
                        getCurrentMemberId(),
                        getCurrentEnvironmentId(),
                        encode(getCurrentRoleIds()),
                        watch ? "watch" : "work",
                        parent,
                        scopeKey,
                        encode(source),
                        watch ? "active" : "ready",
                        cadence,
                        budget,
                        watch)
                == 1;
    }

    // Revocation must also work when the member has lost read or command access.
    // Do not execute any business command or reopen a completed receipt.
    void revokeChildren(String parent) {
        var children =
                db.queryForList(
                        """
            UPDATE ab_agent_analysis_monitor SET state='cancelled', revision=revision+1, due_at=NULL, checked_at=now()
            """
                                + OWN
                                + """
            AND parent_pid=? AND kind='work' AND state IN ('ready','running','queued','blocked','paused','partial')
            RETURNING pid
            """,
                        String.class,
                        getCurrentTenantId(),
                        getCurrentUserId(),
                        getCurrentMemberId(),
                        getCurrentEnvironmentId(),
                        parent);
        for (String id : children) {
            db.update(
                    """
                UPDATE ab_agent_analysis_action SET state='cancelled', revision=revision+1, updated_at=now()
                WHERE tenant_id=? AND user_id=? AND member_id=? AND analysis_id=?
                    AND state IN ('preview','running','queued','paused','partial')
                """,
                    getCurrentTenantId(),
                    getCurrentUserId(),
                    getCurrentMemberId(),
                    id);
        }
    }

    void workState(String id, String state) {
        db.update(
                """
            UPDATE ab_agent_analysis_monitor SET state=?, revision=revision+1, checked_at=now(),
              due_at=CASE WHEN ?='queued' THEN now() END
            """
                        + OWN
                        + " AND pid=? AND kind='work'",
                state,
                state,
                getCurrentTenantId(),
                getCurrentUserId(),
                getCurrentMemberId(),
                getCurrentEnvironmentId(),
                id);
    }
}

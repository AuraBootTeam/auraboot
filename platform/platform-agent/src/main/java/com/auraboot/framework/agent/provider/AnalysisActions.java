package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

import com.auraboot.framework.agent.provider.AnalysisActionCatalog.Binding;
import com.auraboot.framework.agent.provider.AnalysisActionCatalog.Candidate;
import com.auraboot.framework.application.tenant.MetaContext;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.*;

/**
 * One transaction per user-approved row. Both the command and its receipt commit or roll back
 * together.
 */
@Service
@RequiredArgsConstructor
public class AnalysisActions {
    private final JdbcTemplate jdbc;
    private final PlatformTransactionManager transactions;
    private final ObjectMapper json;
    private final AnalysisActionCatalog catalog;
    private final RelatedSetQuery sets;
    private final AnalysisHistory history;
    private final ObservationStore monitors;
    private final ObservationService observations;

    public record AnalysisActionRequest(String op, int revision, List<Integer> selected) {}

    public record AnalysisActionItem(String label, String evidence, String status, String result) {}

    public record AnalysisActionReceipt(
            int revision,
            String state,
            String action,
            String target,
            List<AnalysisActionItem> rows) {}

    record Line(Candidate candidate, String status, String result) {}

    record Batch(String model, Binding binding, List<Line> lines) {}

    record Stored(int revision, String state, Batch batch) {}

    public AnalysisActionReceipt apply(String id, AnalysisActionRequest request) {
        if (id == null
                || !id.matches("[a-f0-9]{32}")
                || request == null
                || request.op() == null
                || MetaContext.getCurrentTenantId() == null
                || MetaContext.getCurrentUserId() == null
                || MetaContext.getCurrentMemberId() == null) throw unavailable();
        var tx = new TransactionTemplate(transactions);
        tx.setIsolationLevel(
                org.springframework.transaction.TransactionDefinition.ISOLATION_SERIALIZABLE);
        try {
            return tx.execute(status -> update(id, request, false));
        } catch (RowFailed failure) {
            return tx.execute(status -> update(id, request, true));
        }
    }

    private static final class RowFailed extends RuntimeException {
        RowFailed(Throwable cause) {
            super(cause);
        }
    }

    private AnalysisActionReceipt update(String id, AnalysisActionRequest request, boolean failed) {
        var tenant = MetaContext.getCurrentTenantId();
        var user = MetaContext.getCurrentUserId();
        var member = MetaContext.getCurrentMemberId();
        var op = request.op();
        var work = monitors.get(id, true);
        if (work != null) {
            if (work.watch()) throw unavailable();
            monitors.validate(work);
            if (!Set.of("preview", "cancel", "pause", "export").contains(op)) monitors.requireLive(work);
        }
        var source = work == null ? sets.forAction(id) : work.source();
        var model = (String) source.plan().get("page");
        if(source.plan().containsKey("deadline") && (work==null||work.parent()==null))throw unavailable();
        var binding = catalog.resolve(source);
        if (work != null && work.parent() != null) observations.validateBinding(source,binding);
        if (work != null && work.parent() != null && binding.task()) {
            var ownerField = observations.ownerField(model);
            for (String pid : source.ids()) if (!observations.mine(model,pid,ownerField)) throw unavailable();
        }
        var stored =
                jdbc.query(
                        """
                SELECT revision,state,detail::text FROM ab_agent_analysis_action
                WHERE tenant_id=? AND user_id=? AND member_id=? AND analysis_id=? FOR UPDATE
                """,
                        (rs, i) ->
                                new Stored(rs.getInt(1), rs.getString(2), decode(rs.getString(3))),
                        tenant,
                        user,
                        member,
                        id);
        if (stored.isEmpty()) {
            if (!"preview".equals(op) || work != null && !work.live()) throw unavailable();
            var eligible = sets.eligible(source);
            var lines = new ArrayList<Line>();
            for (var pid : source.ids()) {
                if (!eligible.contains(pid)) throw unavailable();
                var candidate = catalog.inspect(model, pid, binding);
                lines.add(new Line(candidate, candidate.status(), null));
            }
            if (!source.rows().equals(lines.stream().map(l -> l.candidate().label()).toList()))
                throw unavailable();
            var batch = new Batch(model, binding, lines);
            jdbc.update(
                    """
                    INSERT INTO ab_agent_analysis_action(pid,tenant_id,user_id,member_id,analysis_id,state,detail)
                    VALUES (?,?,?,?,?,'preview',?::jsonb)
                    """,
                    UUID.randomUUID().toString().replace("-", ""),
                    tenant,
                    user,
                    member,
                    id,
                    encode(batch));
            return view(0, "preview", batch);
        }
        var saved = stored.getFirst();
        var batch = saved.batch();
        if (!model.equals(batch.model()) || !binding.equals(batch.binding())) throw unavailable();
        String state = saved.state();
        int version = saved.revision();
        for (var line : batch.lines())
            catalog.ensureVisible(model, line.candidate().pid(), binding, line.result());
        if ("export".equals(op)) {
            if (!history.downloadable(source.versions().keySet())
                    || !history.downloadable(Set.of(binding.model()))) throw unavailable();
            return view(version, state, batch);
        }
        if ("preview".equals(op) || request.revision() != version)
            return view(version, state, batch);
        var lines = batch.lines();
        switch (op) {
            case "confirm" -> {
                if (!"preview".equals(state)) throw unavailable();
                var selected = selection(request.selected(), lines);
                if (work == null && !monitors.delegatedSession() && !monitors.save(source, null, null, 0, 0)) throw unavailable();
                for (int i = 0; i < lines.size(); i++) {
                    var line = lines.get(i);
                    if ("ready".equals(line.status()))
                        lines.set(
                                i,
                                new Line(
                                        line.candidate(),
                                        selected.contains(i) ? "pending" : "excluded",
                                        null));
                }
                state = "running";
            }
            case "background" -> {
                if (work == null || !"running".equals(state)) throw unavailable();
                state = "queued";
            }
            case "pause" -> {
                if (!Set.of("running", "queued").contains(state)) throw unavailable();
                state = "paused";
            }
            case "resume" -> {
                if (!"paused".equals(state)) throw unavailable();
                state = "running";
            }
            case "cancel" -> {
                if (!Set.of("preview", "running", "queued", "paused", "partial").contains(state))
                    throw unavailable();
                lines.replaceAll(AnalysisActions::cancelPending);
                state = "cancelled";
            }
            case "retry" -> {
                if (!"partial".equals(state)
                        || lines.stream().noneMatch(l -> "failed".equals(l.status())))
                    throw unavailable();
                lines.replaceAll(
                        line ->
                                "failed".equals(line.status())
                                        ? new Line(line.candidate(), "pending", null)
                                        : line);
                state = "running";
            }
            case "next" -> {
                if (!Set.of("running", "queued").contains(state)) throw unavailable();
                var pending =
                        lines.stream()
                                .filter(l -> "pending".equals(l.status()))
                                .findFirst()
                                .orElseThrow();
                var candidate = pending.candidate();
                var line =
                        failed
                                ? new Line(candidate, "failed", null)
                                : execute(id, batch, candidate, source);
                lines.set(lines.indexOf(pending), line);
                if (lines.stream().noneMatch(l -> "pending".equals(l.status()))) {
                    state =
                            lines.stream()
                                            .anyMatch(
                                                    l ->
                                                            Set.of("failed", "conflict", "denied")
                                                                    .contains(l.status()))
                                    ? "partial"
                                    : "finished";
                }
            }
            default -> throw unavailable();
        }
        jdbc.update(
                """
                UPDATE ab_agent_analysis_action SET revision=revision+1, state=?,detail=?::jsonb,updated_at=now()
                  WHERE tenant_id=? AND user_id=? AND member_id=? AND analysis_id=?
                """,
                state,
                encode(batch),
                tenant,
                user,
                member,
                id);
        monitors.workState(id, state);
        return view(version + 1, state, batch);
    }

    void advance(String id) {
        var revision = jdbc.queryForObject("""
            SELECT revision FROM ab_agent_analysis_action WHERE tenant_id=? AND member_id=? AND user_id=?
                AND analysis_id=? AND state='queued'
            """, Integer.class, MetaContext.getCurrentTenantId(), MetaContext.getCurrentMemberId(),
                MetaContext.getCurrentUserId(), id);
        apply(id, new AnalysisActionRequest("next", revision, List.of()));
    }

    static Set<Integer> selection(List<Integer> requested, List<Line> lines) {
        if (requested == null || requested.isEmpty() || requested.size() > lines.size())
            throw unavailable();
        var result = new HashSet<Integer>();
        for (var i : requested) {
            if (i == null
                    || i < 0
                    || i >= lines.size()
                    || !result.add(i)
                    || !"ready".equals(lines.get(i).status())) throw unavailable();
        }
        return result;
    }

    private Line execute(
            String id, Batch batch, Candidate candidate, AnalysisHistory.Snapshot source) {
        // Also serialize different analyses that select the same business record.
        String key = MetaContext.getCurrentTenantId() + ":" + batch.model() + ":" + candidate.pid();
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", rs -> {}, key);
        var current = catalog.inspect(batch.model(), candidate.pid(), batch.binding());
        if ("duplicate".equals(current.status())) return new Line(candidate, "duplicate", null);
        if (!current.equals(candidate) || !sets.eligible(source, candidate.pid()).contains(candidate.pid()))
            return new Line(candidate, "conflict", null);
        try {
            var result =
                    catalog.create(
                            batch.binding(), batch.model(), candidate, id + "-" + candidate.pid());
            return new Line(candidate, "success", result);
        } catch (RuntimeException problem) {
            throw new RowFailed(problem);
        }
    }

    static Line cancelPending(Line line) {
        return Set.of("ready", "pending", "failed").contains(line.status())
                ? new Line(line.candidate(), "cancelled", null) : line;
    }

    private AnalysisActionReceipt view(int revision, String state, Batch batch) {
        return new AnalysisActionReceipt(
                revision,
                state,
                batch.binding().label(),
                batch.binding().model(),
                batch.lines().stream()
                        .map(line -> "cancelled".equals(state) ? cancelPending(line) : line)
                        .map(
                                line ->
                                        new AnalysisActionItem(
                                                line.candidate().label(),
                                                line.candidate().evidence(),
                                                line.status(),
                                                line.result()))
                        .toList());
    }

    private String encode(Batch batch) {
        try {
            return json.writeValueAsString(batch);
        } catch (JsonProcessingException invalid) {
            throw unavailable();
        }
    }

    private Batch decode(String data) {
        try {
            return json.readValue(data, Batch.class);
        } catch (JsonProcessingException invalid) {
            throw unavailable();
        }
    }
}

package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;
import static com.auraboot.framework.application.tenant.MetaContext.*;

import com.auraboot.framework.agent.provider.ObservationStore.Case;
import com.auraboot.framework.agent.provider.ObservationStore.Job;
import com.auraboot.framework.meta.service.DynamicDataService;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.*;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ObservationService {
    private final ObservationStore store;
    private final JdbcTemplate db;
    private final RelatedSetQuery sets;
    private final AnalysisHistory history;
    private final RelatedRecordQuery records;
    private final DynamicDataService data;
    private final AnalysisActionCatalog catalog;
    private final RepairObservation repairs;

    void validateBinding(AnalysisHistory.Snapshot source, AnalysisActionCatalog.Binding binding) {
        if (binding.deadline()) {
            if (!binding.version().equals(source.receipt().get("actionVersion")))
                throw unavailable();
            return;
        }
        var stamp = source.receipt().get("repairStamp");
        if (binding.task()) {
            if (stamp != null) throw unavailable();
        } else if (!repairs.stamp((String) source.plan().get("page"), binding).equals(stamp))
            throw unavailable();
    }

    public record ObservationChange(String op, String id, int revision, int minutes, int checks) {}

    public record ObservationItem(String label, String status, long since, int reminders) {}

    public record ObservationEntry(
            String id,
            String kind,
            String state,
            int revision,
            int minutes,
            int remaining,
            Instant checked,
            Instant due,
            Instant expires,
            String conditions,
            List<ObservationItem> items,
            String parent) {}

    public record ObservationFeed(List<ObservationEntry> entries, String reviewId) {}

    static String randomId() {
        return UUID.randomUUID().toString().replace("-", "");
    }

    @Transactional(isolation = Isolation.SERIALIZABLE, timeout = 30)
    public ObservationFeed apply(ObservationChange change) {
        if (getCurrentMemberId() == null
                || getCurrentUserId() == null
                || getCurrentTenantId() == null
                || change == null
                || change.op() == null) throw unavailable();
        if ("alerts".equals(change.op())) {
            var alerts =
                    store.list(true).stream()
                            .map(this::entry)
                            .filter(
                                    e ->
                                            e.items().stream()
                                                    .anyMatch(ObservationService::needsAttention))
                            .toList();
            return new ObservationFeed(alerts, null);
        }
        String review = null;
        if ("start".equals(change.op())) {
            start(change);
        } else if (!"list".equals(change.op())) {
            var job = store.get(change.id(), true);
            if (job == null || job.revision() != change.revision() || !job.watch())
                throw unavailable();
            switch (change.op()) {
                case "stop" -> transition(job, "cancelled");
                case "pause" -> {
                    if (!"active".equals(job.state())) throw unavailable();
                    transition(job, "paused");
                }
                case "resume" -> {
                    if (!job.live()
                            || !Set.of("paused", "blocked").contains(job.state())
                            || job.remaining() < 1) throw unavailable();
                    store.validate(job);
                    transition(job, "active");
                }
                case "check" -> scan(job);
                case "review" -> review = review(job);
                default -> throw unavailable();
            }
        }
        return new ObservationFeed(store.list(false).stream().map(this::entry).toList(), review);
    }

    private void transition(Job job, String state) {
        db.update(
                """
            UPDATE ab_agent_analysis_monitor SET state=?, revision=revision+1,
                due_at=CASE WHEN ?='active' THEN now() END WHERE pid=?
            """,
                state,
                state,
                job.id());
        if ("cancelled".equals(state)) store.revokeChildren(job.id());
    }

    private void start(ObservationChange request) {
        if (!Set.of(1, 60, 120, 1440).contains(request.minutes())
                || request.checks() < 1
                || request.checks() > 100) throw unavailable();
        var s = history.forAction(request.id());
        var conditions =
                s.plan().containsKey("deadline")
                        ? List.of(s.plan().get("deadline"))
                        : s.plan().get("rules");
        if (!"set_result".equals(s.receipt().get("outcome"))
                || Boolean.TRUE.equals(s.receipt().get("partial"))
                || !(conditions instanceof List<?> rules)
                || !(s.plan().get("scope") instanceof Map<?, ?> scope)
                || !List.of("filters", "selected", "excluded").stream()
                        .allMatch(k -> List.of().equals(scope.get(k)))) throw unavailable();
        var model = (String) s.plan().get("page");
        var binding = catalog.resolve(s);
        var receipt = new LinkedHashMap<>(s.receipt());
        if ((!binding.deadline()
                        && binding.task() == Boolean.TRUE.equals(receipt.get("repairWatch")))
                || !Boolean.TRUE.equals(receipt.get("monitorable"))) throw unavailable();
        if (binding.deadline()) receipt.put("actionVersion", binding.version());
        else if (binding.task()) ownerField(model);
        else receipt.put("repairStamp", repairs.stamp(model, binding));
        var watch =
                new AnalysisHistory.Snapshot(
                        randomId(),
                        null,
                        null,
                        s.plan(),
                        s.versions(),
                        receipt,
                        List.of(),
                        List.of());
        db.query("SELECT pg_advisory_xact_lock(?)", rs -> {}, getCurrentMemberId());
        db.update(
                """
            UPDATE ab_agent_analysis_monitor SET state='expired',due_at=NULL WHERE tenant_id=? AND member_id=?
              AND kind='watch' AND state IN ('active','blocked','paused') AND expires_at<=now()
            """,
                getCurrentTenantId(),
                getCurrentMemberId());
        if (db.queryForObject(
                        """
            SELECT count(*) FROM ab_agent_analysis_monitor WHERE tenant_id=? AND member_id=?
              AND kind='watch' AND state IN ('active','blocked','paused')
            """,
                        Integer.class,
                        getCurrentTenantId(),
                        getCurrentMemberId())
                >= 10) throw unavailable();
        if (!store.save(
                watch, null, fingerprint(model, scope, rules), request.minutes(), request.checks()))
            throw unavailable();
    }

    // Order of conjunctions and dictionary alternatives does not create a different delegation.
    static String fingerprint(String model, Map<?, ?> scope, List<?> rules) {
        try {
            var key = canonical(List.of(model, scope, rules));
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(key.getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static String canonical(Object value) {
        if (value instanceof List<?> list)
            return "L" + list.stream().map(ObservationService::canonical).sorted().toList();
        if (value instanceof Map<?, ?> map) {
            var items = new TreeMap<String, String>();
            map.forEach(
                    (k, v) -> {
                        if ("path".equals(k) && v instanceof List<?> path) {
                            items.put(
                                    "path",
                                    "P"
                                            + path.stream()
                                                    .map(ObservationService::canonical)
                                                    .toList());
                        } else
                            items.put(
                                    k.toString(),
                                    canonical(
                                            "value".equals(k) && "in".equals(map.get("op"))
                                                    ? Arrays.stream(v.toString().split("[,，]"))
                                                            .map(String::strip)
                                                            .distinct()
                                                            .toList()
                                                    : v));
                    });
            return "M" + items;
        }
        return "S" + String.valueOf(value).length() + ":" + value;
    }

    String ownerField(String model) {
        var node = records.node(getCurrentTenantId(), model);
        var keys =
                node.fields().entrySet().stream()
                        .filter(
                                e ->
                                        e.getKey().endsWith("_owner")
                                                && node.visible().contains(e.getKey())
                                                && "sys_user".equals(e.getValue().target()))
                        .toList();
        if (keys.size() != 1) throw unavailable();
        return keys.getFirst().getKey();
    }

    boolean mine(String model, String pid, String field) {
        var row = data.getById(model, pid);
        return row != null
                && pid.equals(row.get("pid"))
                && getCurrentUserPid() != null
                && getCurrentUserPid().equals(row.get(field));
    }

    private Map<String, String> visible(String model, Set<String> ids) {
        var node = records.node(getCurrentTenantId(), model);
        if (node.title() == null || !node.visible().contains(node.title())) throw unavailable();
        var labels = new HashMap<String, String>();
        for (var row : sets.readLinked(model, "pid", ids, 120))
            labels.put((String) row.get("pid"), RelatedAggregation.title(row.get(node.title())));
        return labels;
    }

    private Map<String, String> owned(String model, Set<String> ids) {
        var node = records.node(getCurrentTenantId(), model);
        if (node.title() == null
                || !node.visible().contains(node.title())
                || getCurrentUserPid() == null) throw unavailable();
        var field = ownerField(model);
        var result = new HashMap<String, String>();
        for (var row : sets.readLinked(model, "pid", ids, 120)) {
            if (getCurrentUserPid().equals(row.get(field)))
                result.put(
                        (String) row.get("pid"), RelatedAggregation.title(row.get(node.title())));
        }
        return result;
    }

    private ObservationEntry entry(Job job) {
        String state =
                job.live()
                        ? job.state()
                        : "cancelled".equals(job.state()) ? "cancelled" : "expired";
        // Work labels and links are fetched through the separately authorized receipt.
        if (!job.watch() || !job.live()) return summary(job, state, "", List.of());
        try {
            store.validate(job);
            var source = job.source();
            var model = (String) source.plan().get("page");
            for (String code : source.versions().keySet()) records.node(getCurrentTenantId(), code);
            var items = new ArrayList<ObservationItem>();
            var binding = catalog.resolve(source);
            validateBinding(source, binding);
            var keys =
                    job.cases().stream()
                            .map(Case::pid)
                            .collect(java.util.stream.Collectors.toSet());
            if (binding.deadline()) {
                var fresh = sets.observe(source);
                var titles = sets.readLinked(model, "pid", keys, 100);
                var title = records.node(getCurrentTenantId(), model).title();
                for (var row : titles) {
                    String pid = (String) row.get("pid");
                    for (var c : job.cases())
                        if (pid.equals(c.pid())) {
                            int i = fresh.ids().indexOf(pid);
                            String label =
                                    i < 0
                                            ? RelatedAggregation.title(row.get(title))
                                            : (String)
                                                    ((List<?>) fresh.receipt().get("rows")).get(i);
                            String status =
                                    i < 0
                                            ? (fresh.contacts().contains(pid)
                                                    ? "fulfilled"
                                                    : "changed")
                                            : c.status();
                            if (i >= 0 && !Set.of("overdue", "arranged").contains(status))
                                status = "changed";
                            items.add(new ObservationItem(label, status, c.since(), c.reminders()));
                        }
                }
                items.sort(
                        Comparator.comparingInt(
                                item ->
                                        ((List<?>) fresh.receipt().get("rows"))
                                                .indexOf(item.label())));
            } else if (binding.task()) {
                var labels = owned(model, keys);
                for (var c : job.cases())
                    if (labels.containsKey(c.pid()))
                        items.add(
                                new ObservationItem(
                                        labels.get(c.pid()), c.status(), c.since(), c.reminders()));
            } else {
                var visible = repairs.read(model, binding, keys);
                for (var c : job.cases()) {
                    var row = visible.get(c.pid());
                    if (row == null || !row.group().equals(c.group())) continue;
                    items.add(
                            new ObservationItem(
                                    row.equipment()
                                            + " · "
                                            + row.label()
                                            + " · "
                                            + row.group().fault()
                                            + " · 可见同类工单 "
                                            + row.related().size()
                                            + " 条",
                                    c.status(),
                                    c.since(),
                                    c.reminders()));
                }
            }
            var scope = (Map<?, ?>) source.plan().get("scope");
            String keyword = String.valueOf(scope.get("keyword"));
            return summary(
                    job,
                    state,
                    (keyword.isBlank() ? "" : "「" + keyword + "」 ")
                            + source.receipt().get("conditions"),
                    items);
        } catch (IllegalArgumentException denied) {
            return summary(job, "blocked", "", List.of());
        }
    }

    private ObservationEntry summary(
            Job job, String state, String conditions, List<ObservationItem> items) {
        return new ObservationEntry(
                job.id(),
                job.kind(),
                state,
                job.revision(),
                job.cadence(),
                job.remaining(),
                job.checked(),
                job.due(),
                job.expires(),
                conditions,
                items,
                job.parent());
    }

    private String review(Job job) {
        store.requireLive(job);
        if (!job.reviewable()) throw unavailable();
        var source = job.source();
        var model = (String) source.plan().get("page");
        var latest = sets.observe(source);
        var binding = catalog.resolve(source);
        validateBinding(source, binding);
        var current =
                binding.task() ? owned(model, Set.copyOf(latest.ids())) : Map.<String, String>of();
        var evidence =
                binding.task() || binding.deadline()
                        ? Map.<String, RepairObservation.Evidence>of()
                        : repairs.read(model, binding, Set.copyOf(latest.ids()));
        var ids = new ArrayList<String>();
        var labels = new ArrayList<Object>();
        for (var c : job.cases()) {
            if (binding.deadline()) {
                int index = latest.ids().indexOf(c.pid());
                if (index >= 0 && "overdue".equals(c.status())) {
                    ids.add(c.pid());
                    labels.add(latest.rows().get(index));
                }
                continue;
            }
            if (!binding.task()) {
                var row = evidence.get(c.pid());
                if (row == null
                        || !RepairObservation.actionable(c.status())
                        || !row.group().equals(c.group())
                        || row.related().size() < 2
                        || !"inspection".equals(row.outcome())) continue;
                ids.add(c.pid());
                labels.add(row.label());
                continue;
            }
            if (!open(c.status()) || !current.containsKey(c.pid())) continue;
            ids.add(c.pid());
            labels.add(current.get(c.pid()));
        }
        if (ids.isEmpty()) throw unavailable();
        var snapshot =
                new AnalysisHistory.Snapshot(
                        randomId(),
                        null,
                        null,
                        source.plan(),
                        source.versions(),
                        source.receipt(),
                        labels,
                        ids);
        if (!store.save(snapshot, job.id(), null, 0, 0)) throw unavailable();
        return snapshot.id();
    }

    private static boolean needsAttention(ObservationItem item) {
        return Set.of(
                        "attention",
                        "reminder",
                        "overdue",
                        "inspection",
                        "recurring",
                        "rejected",
                        "uncertain",
                        "inspectionDue",
                        "reviewDue")
                .contains(item.status());
    }

    static boolean open(String status) {
        return Set.of("attention", "waiting", "reminder").contains(status);
    }

    static Case next(Case old, String pid, String label, boolean task, long now) {
        return Lifecycle.CONTACT.advance(old, pid, label, task, now);
    }

    // The event that closes an issue is independent of its pending action.
    enum Lifecycle {
        CONTACT("attention", "waiting", "resolved"),
        BALANCE("overdue", "arranged", "fulfilled");
        final String initial, waiting, closed;

        Lifecycle(String initial, String waiting, String closed) {
            this.initial = initial;
            this.waiting = waiting;
            this.closed = closed;
        }

        boolean ongoing(String state) {
            return state.equals(initial)
                    || state.equals(waiting)
                    || (this == CONTACT && state.equals("reminder"));
        }

        Case advance(Case old, String pid, String label, boolean task, long now) {
            boolean ongoing = old != null && ongoing(old.status());
            long since = ongoing ? old.since() : now;
            long notified = ongoing ? old.notified() : now;
            int reminders = ongoing ? old.reminders() : 0;
            if (now - notified >= 86400) {
                notified = now;
                reminders++;
            }
            return new Case(
                    pid,
                    label,
                    since,
                    this == CONTACT && reminders > 0 ? "reminder" : task ? waiting : initial,
                    reminders,
                    notified);
        }

        Case retire(Case old, boolean verified) {
            if (this == CONTACT && !ongoing(old.status())) return old;
            return new Case(
                    old.pid(),
                    old.label(),
                    old.since(),
                    verified ? closed : "changed",
                    old.reminders(),
                    old.notified());
        }
    }

    void scan(Job job) {
        store.requireLive(job);
        if (!job.watch() || !"active".equals(job.state()) || job.remaining() < 1)
            throw unavailable();
        var s = job.source();
        var model = (String) s.plan().get("page");
        var binding = catalog.resolve(s);
        validateBinding(s, binding);
        var hit = sets.observe(s, job.id(), job.remaining() % 12 == 0);
        var previous = new LinkedHashMap<String, Case>();
        job.cases().forEach(c -> previous.put(c.pid(), c));
        var cases = new ArrayList<Case>();
        long now = Instant.now().getEpochSecond();
        var ids = new HashSet<>(hit.ids());
        ids.addAll(previous.keySet());
        if (!binding.deadline() && !binding.task()) {
            cases.addAll(
                    RepairObservation.assess(
                            repairs.read(model, binding, ids),
                            Set.copyOf(hit.ids()),
                            previous,
                            now));
        } else {
            var lifecycle = binding.deadline() ? Lifecycle.BALANCE : Lifecycle.CONTACT;
            var labels = binding.deadline() ? visible(model, ids) : owned(model, ids);
            var current = new LinkedHashSet<>(hit.ids());
            current.retainAll(labels.keySet());
            var pending = catalog.pendingTasks(model, binding, current);
            for (String pid : current) {
                cases.add(
                        lifecycle.advance(
                                previous.remove(pid),
                                pid,
                                labels.get(pid),
                                pending.contains(pid),
                                now));
            }
            for (var old : previous.values()) {
                if (labels.containsKey(old.pid()))
                    cases.add(lifecycle.retire(old, hit.contacts().contains(old.pid())));
            }
        }
        if (cases.size() > 100) throw unavailable();
        db.update(
                """
            UPDATE ab_agent_analysis_monitor SET cases=?::jsonb, checked_at=now(),revision=revision+1,
              remaining=remaining-1,due_at=CASE WHEN remaining>1 THEN now() + cadence*interval '1 minute' END,
              state=CASE WHEN remaining=1 THEN 'exhausted' ELSE 'active' END WHERE pid=?
            """,
                store.encode(cases),
                job.id());
    }
}

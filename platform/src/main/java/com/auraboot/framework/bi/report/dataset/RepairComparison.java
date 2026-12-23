package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.ResultLineage;
import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigDecimal;
import java.util.*;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

/** Stateless dry run. Confirmation repeats all reads under the caller's current grants. */
@Service
@RequiredArgsConstructor
public class RepairComparison {
    private final DatasetEngine engine;
    private final ObjectMapper json;
    private final ReportStorageService storage;

    public record RepairInput(String code, String pid, Integer revision, Map<String, JsonNode> parameters,
                              JsonNode before, JsonNode after, String expected) {}
    public record RepairDelta(String kind, String label, int row, int column, String before,
                              String after, String delta, List<String> inputs) {}
    public record ReportDifference(String proof, int checked, List<RepairDelta> rows) {}
    private record Change(JsonNode oldMeasure, JsonNode newMeasure, String guard, String divisor) {}
    private record Key(String kind, String id, Object rows, Object columns) {}
    private record Value(String label, int row, int column, String text, List<String> inputs) {}
    private record Side(String snapshot, List<ReportAudit.Issue> issues, Map<Key, Value> values,
                        int checked) {}

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public ReportDifference compare(RepairInput input, QualityPolicy.Policy rules) {
        var actor = MetaContext.snapshot();
        require(input.code() != null && input.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}")
                && input.before() != null && input.after() != null, 422, "INVALID_REPORT");
        if (input.pid() != null) {
            var report = storage.findByPid(input.pid());
            require(report != null && actor.tenantId().equals(report.getTenantId())
                    && Objects.equals(input.revision(), report.getVersion()), 409, "STALE_DRAFT");
        }
        Change change = change(input.before(), input.after());
        var before = run(input, change, false, rules);
        var after = run(input, change, true, rules);
        require(before.snapshot.equals(after.snapshot), 409, "SOURCE_CHANGED");
        var existing = new ArrayList<>(before.issues);
        for (var issue : after.issues) require(existing.remove(issue), 422, "NEW_DIAGNOSTIC");
        var rows = differences(before.values, after.values);
        var seal = new RepairEvidence(json, null);
        seal.include(Arrays.asList(actor.tenantId(), actor.envId(), actor.memberId(), input.pid(),
                input.revision(), input.code(), input.parameters(), input.before(), input.after(),
                rules.revision(), before.snapshot, before.issues, after.issues, rows));
        String proof = seal.finish();
        require(input.expected() == null || proof.equals(input.expected()), 409, "STALE_PROOF");
        return new ReportDifference(proof, before.checked + after.checked, rows);
    }

    private static Change change(JsonNode before, JsonNode after) {
        var copy = before.deepCopy();
        int i = 0;
        for (var m : copy.path("measures")) {
            var next = after.path("measures").path(i++);
            if (m.equals(next)) continue;
            var old = m.deepCopy();
            ((ObjectNode) m).set("field", next.path("field"));
            ((ObjectNode) m).set("op", next.path("op"));
            require("aggregate".equals(m.path("kind").asText()) && copy.equals(after), 422, "MEASURE_ONLY");
            return new Change(old, next, null, null);
        }
        var sheets = WorkbookGrid.ordered(after);
        int sheet = 0;
        for (var part : WorkbookGrid.ordered(copy)) {
            var cells = sheets.get(sheet++).at("/layout/cells");
            int index = 0;
            for (var cell : part.at("/layout/cells")) {
                var other = cells.path(index++);
                if (cell.equals(other)) continue;
                var expr = cell.at("/content/expr");
                var guard = other.at("/content/expr");
                ((ObjectNode) cell.path("content")).set("expr", guard);
                require(copy.equals(after) && "error".equals(copy.at("/policy/divisionByZero").asText())
                        && "div".equals(expr.path("op").asText()) && "if".equals(guard.path("kind").asText())
                        && guard.path("else").equals(expr)
                        && "eq".equals(guard.at("/condition/op").asText())
                        && guard.at("/condition/left").equals(expr.path("right"))
                        && "0".equals(guard.at("/condition/right/value").asText())
                        && "0".equals(guard.at("/then/value").asText()), 422, "GUARD_ONLY");
                return new Change(null, null, cell.path("id").asText(), expr.at("/right/cell").asText());
            }
        }
        throw new IllegalArgumentException("No repair");
    }

    private Side run(RepairInput input, Change change, boolean candidate, QualityPolicy.Policy rules) {
        var doc = candidate ? input.after() : input.before().deepCopy();
        // Project the failing divisor as null only during baseline evaluation. Restore the
        // error marker from actual instance reads; never subtract an error as zero.
        if (!candidate && change.guard != null)
            ((ObjectNode) doc.path("policy")).put("divisionByZero", "null");
        var trial = new DatasetEngine.Trial(input.code(), doc, input.parameters(), null, null);
        var evidence = new RepairEvidence(json, candidate ? change.newMeasure : change.oldMeasure);
        var audit = new ReportAudit(false);
        String mode = doc.at("/layout/kind").asText();
        var values = new LinkedHashMap<Key, Value>();
        var trace = new InstanceLineage();
        var preview = audit.collect(() -> {
            if (!"block".equals(mode)) return engine.calculate(trial, trace, evidence).preview();
            var facts = engine.blocks(trial, evidence);
            int block = 0;
            for (var b : facts.blocks()) {
                block++;
                if (!b.has("dataset")) continue;
                int row = 0;
                var axes = BlockFacts.previewAxes(b);
                String dataset = b.path("dataset").asText();
                var groups = facts.groups(dataset, axes);
                evidence.groups(dataset, axes, facts.rows(dataset), groups);
                for (var group : groups.entrySet()) {
                    row++;
                    int column = 0;
                    for (var entry : group.getValue().entrySet()) {
                        String id = entry.getKey();
                        values.put(new Key("block", id, block, group.getKey()),
                                new Value("#" + block + " · " + label(doc, id), row, ++column,
                                        decimal(entry.getValue()), List.of()));
                        require(values.size() <= 4096, 422, "REVIEW_LIMIT");
                    }
                }
            }
            return facts.preview();
        });
        evidence.include(preview.sources());
        evidence.verify(preview.totals());
        int checked = change.guard == null ? 1 + evidence.groupsChecked : 0;
        for (var entry : preview.totals().entrySet())
            values.put(new Key("total", entry.getKey(), 0, 0),
                    new Value(label(doc, entry.getKey()), 0, 0, decimal(entry.getValue()), List.of()));
        if ("cellGrid".equals(mode)) {
            var labels = new HashMap<String, String>();
            for (var n : ResultLineage.build(doc, true, null, null, null).nodes())
                if (n.target() != null) labels.put(n.target(), n.label());
            var snapshot = trace.snapshot();
            require(!snapshot.truncated(), 422, "REVIEW_LIMIT");
            var byId = new LinkedHashMap<String, Queue<ReportInstances.Cell>>();
            for (var c : preview.instances()) {
                require(c.child() == null, 422, "NESTED_REVIEW");
                byId.computeIfAbsent(c.id(), k -> new ArrayDeque<>()).add(c);
            }
            var reads = snapshot.instances();
            // Independent verification currently covers scalar guards and reductions only.
            require(reads.stream().noneMatch(r -> !r.ranges().isEmpty()), 422, "NO_EVIDENCE");
            var cells = reads.stream().map(r -> byId.get(r.target()).remove()).toList();
            require(cells.size() == preview.instances().size(), 422, "NO_EVIDENCE");
            var errors = new HashSet<Integer>();
            for (int i = 0; i < reads.size(); i++) {
                var r = reads.get(i);
                var c = cells.get(i);
                var inputs = r.reads().stream().map(reads::get)
                        .map(d -> labels.getOrDefault(d.target(), d.target()) + " [" + d.row() + "," + d.column() + "]").toList();
                String value = c.value();
                if (c.id().equals(change.guard)) {
                    var divisor = r.reads().stream().map(cells::get)
                            .filter(d -> d.id().equals(change.divisor)).findFirst().orElseThrow();
                    if (divisor.value() != null && new BigDecimal(divisor.value()).signum() == 0) {
                        if (candidate) require(value != null && new BigDecimal(value).signum() == 0, 422, "CHECK_FAILED");
                        else {
                            errors.add(i);
                            value = "#DIV/0!";
                        }
                        checked++;
                    }
                }
                if (!candidate && r.reads().stream().anyMatch(errors::contains)) {
                    errors.add(i);
                    value = "#DIV/0!";
                }
                var previous = values.put(new Key("cell", c.id(), c.row(), c.column()),
                        new Value(labels.getOrDefault(c.id(), c.id()), r.row(), r.column(), value, inputs));
                require(previous == null, 422, "AMBIGUOUS_CELL");
            }
        }
        require(checked > 0, 422, "NO_EVIDENCE");
        return new Side(evidence.finish(), ReportAudit.assess(mode, audit.reads(), rules.rules()).issues(),
                values, checked);
    }

    private static String label(JsonNode doc, String id) {
        for (var m : doc.path("measures"))
            if (id.equals(m.path("id").asText())) return m.path("label").asText(id);
        return id;
    }

    private static String decimal(BigDecimal n) {
        return n == null ? null : n.stripTrailingZeros().toPlainString();
    }

    static String delta(String before, String after) {
        if (before == null || after == null) return null;
        try {
            return decimal(new BigDecimal(after).subtract(new BigDecimal(before)));
        } catch (NumberFormatException nonNumeric) {
            return null;
        }
    }

    private static List<RepairDelta> differences(Map<Key, Value> before, Map<Key, Value> after) {
        var rows = new ArrayList<RepairDelta>();
        require(before.keySet().equals(after.keySet()), 422, "INCOMPATIBLE_AXES");
        after.forEach((key, v) -> {
            var old = before.get(key);
            if (!key.kind.equals("total") && Objects.equals(old.text, v.text)) return;
            rows.add(new RepairDelta(key.kind, v.label, v.row, v.column, old.text, v.text,
                    delta(old.text, v.text), v.inputs));
        });
        return rows;
    }
}

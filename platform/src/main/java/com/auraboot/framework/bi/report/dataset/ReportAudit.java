package com.auraboot.framework.bi.report.dataset;

import io.swagger.v3.oas.annotations.media.Schema;
import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;
import java.util.function.Supplier;

/** Per-execution scope. Only aggregate counts and sanitized plan nodes leave this class. */
public final class ReportAudit {
    private static final ThreadLocal<ReportAudit> ACTIVE = new ThreadLocal<>();
    private final boolean explain;
    private final List<Read> reads = new ArrayList<>();
    private int plans;
    private Sample sample;

    @Schema(name = "ReportQualityOperator")
    public record Operator(String kind, int depth, long rows, double cost) {}
    @Schema(name = "ReportQualityRead")
    public record Read(String sheet, int dataset, boolean history, String strategy,
                       long scanned, long rows, long missing, long repeated,
                       long millis, List<Operator> plan, boolean unavailable) {}
    @Schema(name = "ReportQualityIssue")
    public record Issue(int read, String kind, String rule, int deduction, boolean blocking) {}
    @Schema(name = "ReportQualityAssessment")
    public record Assessment(int score, boolean blocked, List<Issue> issues) {}

    public ReportAudit(boolean explain) {
        this.explain = explain;
    }

    public <T> T collect(Supplier<T> operation) {
        var previous = ACTIVE.get();
        ACTIVE.set(this);
        try {
            return operation.get();
        } finally {
            sample = null;
            if (previous == null) ACTIVE.remove();
            else ACTIVE.set(previous);
        }
    }

    public List<Read> reads() {
        return List.copyOf(reads);
    }

    static final class Sample {
        final List<String> grain;
        final Set<List<Object>> keys = new HashSet<>();
        int rows, missing, repeated;
        boolean attempted;
        long planTime;
        List<Operator> plan = List.of();

        Sample(List<String> grain) {
            this.grain = grain;
        }

        void accept(Map<String, Object> row) {
            rows++;
            if (row.values().stream().anyMatch(v -> v == null || v instanceof String s && s.isBlank()))
                missing++;
            if (!keys.add(grain.stream().map(row::get).toList())) repeated++;
        }
    }

    static Sample start(List<String> grain) {
        var audit = ACTIVE.get();
        if (audit == null) return null;
        return audit.sample = new Sample(grain);
    }

    static boolean active() {
        var audit = ACTIVE.get();
        return audit != null && audit.explain && audit.sample != null && !audit.sample.attempted;
    }

    static Sample planning() {
        var audit = ACTIVE.get();
        if (audit == null || !audit.explain || audit.sample == null
                || audit.sample.attempted || audit.plans >= 12) return null;
        audit.plans++;
        audit.sample.attempted = true;
        return audit.sample;
    }

    static void finish(String sheet, JsonNode doc, String id, boolean history,
                       DatasetReader.Read proof, long start) {
        var audit = ACTIVE.get();
        if (audit == null || audit.sample == null) return;
        var s = audit.sample;
        audit.sample = null;
        int position = 0;
        for (var ds : doc.path("datasets")) {
            position++;
            if (id.equals(ds.path("id").asText())) break;
        }
        audit.reads.add(new Read(sheet, position, history, proof.strategy(), proof.scanned(),
                s.rows, s.missing, s.repeated,
                Math.max(0, System.nanoTime() - start - s.planTime) / 1_000_000,
                s.plan, s.attempted && s.plan.isEmpty()));
    }

    public static Assessment assess(String mode, List<Read> reads, List<QualityPolicy.Rule> rules) {
        var issues = new ArrayList<Issue>();
        for (int i = 0; i < reads.size(); i++) {
            var r = reads.get(i);
            if (r.rows == 0 && !r.history) issues.add(new Issue(i, "EMPTY", null, 15, false));
            if (r.missing > 0) issues.add(new Issue(i, "MISSING", null, 8, false));
            if (r.repeated > 0) issues.add(new Issue(i, "GRAIN", null, 0, false));
            if (r.millis >= 500) issues.add(new Issue(i, "SLOW", null, 8, false));
            if (r.scanned > 1000 && r.scanned > 5 * r.rows)
                issues.add(new Issue(i, "PUSHDOWN", null, 5, false));
            if (r.plan.stream().anyMatch(op -> op.kind.equals("Seq Scan")))
                issues.add(new Issue(i, "SCAN", null, 0, false));
            if (r.plan.stream().anyMatch(op -> op.kind.contains("Sort") && op.rows >= 1000))
                issues.add(new Issue(i, "SORT", null, 3, false));
            if (r.plan.stream().anyMatch(op -> op.kind.equals("Nested Loop") && op.cost >= 1000))
                issues.add(new Issue(i, "JOIN", null, 5, false));
            for (var rule : rules) {
                if (!rule.applies(mode)) continue;
                double value = switch (rule.metric()) {
                    case ROWS -> r.rows;
                    case MISSING -> r.missing;
                    case REPEATED -> r.repeated;
                    case MILLIS -> r.millis;
                    case SCANNED -> r.scanned;
                    case COST -> r.plan.isEmpty() ? Double.NaN : r.plan.getFirst().cost;
                };
                if (rule.comparison() == QualityPolicy.Comparison.ABOVE
                        ? value > rule.threshold() : value < rule.threshold())
                    issues.add(new Issue(i, "CUSTOM", rule.name(), rule.penalty(), rule.blocking()));
            }
        }
        int score = Math.max(0, 100 - issues.stream().mapToInt(Issue::deduction).sum());
        return new Assessment(score, issues.stream().anyMatch(Issue::blocking), List.copyOf(issues));
    }
}

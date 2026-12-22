package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.auraboot.framework.application.tenant.MetaContext;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.function.Function;

/**
 * Incremental CellGrid evaluation. No facts or authorizations survive a request. Re-project the
 * previous lazy read set against the new authorized instance graph. Equal ordered inputs imply the
 * same branches and result for this pure expression.
 */
public final class FormulaRun {
    @Schema(name = "FormulaRunEvent")
    public record Event(String pointer, String operator, String value) {}

    public record Trace(
            String cell,
            List<Object> row,
            List<Object> column,
            boolean reused,
            List<Event> steps) {}

    @Schema(name = "FormulaRunStats")
    public record Stats(
            String run,
            boolean resumed,
            int evaluated,
            int reused,
            int removed,
            boolean traceTruncated,
            List<Trace> traces) {}

    record Owner(Long tenant, Long user, Long member, String code) {}

    private record Entry(String signature, List<Integer> reads, String inputs, Object result) {}

    private record Snapshot(Owner owner, long expires, Map<String, Entry> entries) {}

    static final class Store {
        private final Map<String, Snapshot> sessions = new LinkedHashMap<>();
        private int weight;

        synchronized Map<String, Entry> load(String id, Owner owner) {
            expire();
            var session = sessions.get(id);
            return session != null && session.owner.equals(owner) ? session.entries : Map.of();
        }

        synchronized String publish(Owner owner, Map<String, Entry> entries) {
            expire();
            int size = weight(entries);
            if (size > 500000) return null;
            var it = sessions.values().iterator();
            while (it.hasNext() && (weight + size > 500000 || sessions.size() >= 64)) {
                weight -= weight(it.next().entries);
                it.remove();
            }
            var id = UUID.randomUUID().toString();
            sessions.put(
                    id,
                    new Snapshot(owner, System.nanoTime() + 300_000_000_000L, Map.copyOf(entries)));
            weight += size;
            return id;
        }

        private static int weight(Map<String, Entry> entries) {
            return entries.values().stream()
                    .mapToInt(
                            e ->
                                    4
                                            + e.reads.size()
                                            + (e.result instanceof Lookup.Table t
                                                    ? t.values().size()
                                                    : 0))
                    .sum();
        }

        private void expire() {
            sessions.values()
                    .removeIf(
                            s -> {
                                if (System.nanoTime() - s.expires < 0) return false;
                                weight -= weight(s.entries);
                                return true;
                            });
        }
    }

    private static final Store STORE = new Store();
    InstanceLineage lineage;
    private final Store store;
    private final Owner owner;
    private final Map<String, Entry> prior;
    private final Map<String, Entry> next = new HashMap<>();
    private final String target;
    private final List<Trace> traces = new ArrayList<>();
    private int evaluated, reused, matched, events;
    private boolean truncated;

    static FormulaRun open(String code, String previous, String target) {
        var owner =
                new Owner(
                        MetaContext.getCurrentTenantId(),
                        MetaContext.getCurrentUserId(),
                        MetaContext.getCurrentMemberId(),
                        code);
        check(owner.tenant != null && owner.user != null && owner.member != null, "IDENTITY");
        return new FormulaRun(STORE, owner, previous, target);
    }

    FormulaRun(Store store, Owner owner, String previous, String target) {
        this.owner = owner;
        this.store = store;
        this.prior = store.load(previous, owner);
        this.target = target;
    }

    Stats finish() {
        return new Stats(
                store.publish(owner, next),
                !prior.isEmpty(),
                evaluated,
                reused,
                prior.size() - matched,
                truncated,
                List.copyOf(traces));
    }

    private static String hash(String s) {
        try {
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static String signature(JsonNode expr, JsonNode policy, List<String> fields) {
        return hash(expr.toString() + "|" + policy + "|" + fields);
    }

    BigDecimal evaluate(
            String id,
            List<Object> row,
            List<Object> column,
            String signature,
            ReportFormula formula,
            Function<JsonNode, List<BigDecimal>> project) {
        return (BigDecimal)
                evaluateValue(
                        id,
                        row,
                        column,
                        signature,
                        formula,
                        ref -> {
                            var values = project.apply(ref);
                            return new Lookup.Table(values.size(), 1, new ArrayList<>(values));
                        });
    }

    Object evaluateValue(
            String id,
            List<Object> row,
            List<Object> column,
            String signature,
            ReportFormula formula,
            Function<JsonNode, Lookup.Table> project) {
        String key = hash(id + "|" + typedKey(row) + "|" + typedKey(column));
        var last = prior.get(key);
        if (last != null) matched++;
        boolean debug = id.equals(target) && traces.size() < 100 && events < 4096;
        if (id.equals(target) && !debug) truncated = true;
        var reads = new LinkedHashSet<Integer>();
        var values = new HashMap<Integer, Lookup.Table>();
        Function<Integer, Lookup.Table> current =
                i -> values.computeIfAbsent(i, k -> project.apply(formula.selection(k)));
        if (last != null
                && signature.equals(last.signature)
                && !debug
                && last.inputs.equals(inputHash(last.reads, current))) {
            reused++;
            next.put(key, last);
            return last.result;
        }
        var steps = new ArrayList<Event>();
        var result =
                formula.cellValue(
                        new ReportFormula.Scope() {
                            public BigDecimal measure(String metric) {
                                throw new IllegalStateException("Unexpected metric");
                            }

                            public List<BigDecimal> resolve(JsonNode selection) {
                                return table(selection).numbers();
                            }

                            public List<?> directValues(JsonNode selection) {
                                return table(selection).values();
                            }

                            public Lookup.Table table(JsonNode selection) {
                                int i = formula.index(selection);
                                reads.add(i);
                                return current.apply(i);
                            }

                            public void trace(String pointer, String operator, Object value) {
                                if (!debug) return;
                                if (events >= 4096) {
                                    truncated = true;
                                    return;
                                }
                                events++;
                                steps.add(
                                        new Event(
                                                pointer,
                                                operator,
                                                value instanceof Lookup.Table t
                                                        ? t.rows() + " × " + t.columns()
                                                        : value instanceof BigDecimal n
                                                                ? ReportCalendar.decimal(n)
                                                                : Objects.toString(value, null)));
                            }
                        });
        evaluated++;
        if (debug) traces.add(new Trace(id, row, column, false, List.copyOf(steps)));
        next.put(key, new Entry(signature, List.copyOf(reads), inputHash(reads, current), result));
        return result;
    }

    private static String typedKey(List<Object> key) {
        var b = new StringBuilder();
        for (var v : key) {
            var text = String.valueOf(v);
            b.append(v == null ? "null" : v.getClass().getName())
                    .append(':')
                    .append(text.length())
                    .append(':')
                    .append(text);
        }
        return b.toString();
    }

    private static String inputHash(
            Collection<Integer> reads, Function<Integer, Lookup.Table> current) {
        var parts = new StringBuilder();
        for (int i : reads) {
            parts.append(i).append(':');
            var t = current.apply(i);
            parts.append(t.rows())
                    .append('x')
                    .append(t.columns())
                    .append(':')
                    .append(typedKey(t.values()));
            parts.append(';');
        }
        return hash(parts.toString());
    }
}

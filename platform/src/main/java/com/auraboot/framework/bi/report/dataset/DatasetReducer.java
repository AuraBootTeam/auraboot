package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.math.MathContext;
import java.util.*;

/** Independent hash indexes prevent sibling detail joins from multiplying facts. */
final class DatasetReducer {
    record Group(List<Object> key, Map<String, BigDecimal> values) {}

    record Result(Map<String, BigDecimal> totals, List<Group> groups) {}

    private static final class State {
        BigDecimal sum = BigDecimal.ZERO, min, max;
        long count;

        void add(Object value, String op) {
            if (value == null) return;
            count++;
            if ("count".equals(op)) return;
            var n = (BigDecimal) typed(value, "decimal");
            sum = sum.add(n);
            min = min == null ? n : min.min(n);
            max = max == null ? n : max.max(n);
        }

        BigDecimal result(String op) {
            return switch (op) {
                case "count" -> BigDecimal.valueOf(count);
                case "min" -> min;
                case "max" -> max;
                case "avg" ->
                        count == 0
                                ? null
                                : sum.divide(BigDecimal.valueOf(count), MathContext.DECIMAL128);
                default -> sum;
            };
        }
    }

    static final class Bucket {
        final List<JsonNode> measures;
        final Map<String, State> states = new LinkedHashMap<>();
        final Map<String, SharedRow.Part> parts = new HashMap<>();
        long rows;
        Map<String, BigDecimal> exact;

        Bucket(List<JsonNode> measures) {
            this.measures = measures;
            for (var m : measures) states.put(m.path("id").asText(), new State());
        }

        void add(Map<String, Object> row) {
            rows++;
            measuresLoop:
            for (var m : measures) {
                for (var match : m.path("groupMatch")) {
                    Object value = row.get(match.path("field").asText());
                    if (value == null || !match.path("value").asText().equals(value.toString()))
                        continue measuresLoop;
                }
                String id = m.path("id").asText();
                Object value =
                        switch (m.path("kind").asText()) {
                            case "metric" -> row.get(id);
                            case "countRows" -> 1;
                            default -> row.get(m.path("field").asText());
                        };
                if (row instanceof SharedRow shared && "sum".equals(operation(m))) {
                    var part = shared.parts.get(m.path("field").asText());
                    if (part != null) {
                        parts.computeIfAbsent(id, k -> new SharedRow.Part(part.op)).merge(part);
                        continue;
                    }
                }
                states.get(id).add(value, operation(m));
            }
        }

        String operation(JsonNode m) {
            return "countRows".equals(m.path("kind").asText())
                    ? "count"
                    : m.path("op").asText("sum");
        }

        Map<String, BigDecimal> finish() {
            if (exact != null) return new LinkedHashMap<>(exact);
            var out = new LinkedHashMap<String, BigDecimal>();
            for (var m : measures) {
                String id = m.path("id").asText();
                out.put(
                        id,
                        parts.containsKey(id)
                                ? parts.get(id).value()
                                : states.get(id).result(operation(m)));
            }
            return out;
        }
    }

    private final Map<String, List<JsonNode>> metrics = new LinkedHashMap<>();
    private final Map<String, Bucket> totals = new LinkedHashMap<>();
    private final Map<String, Map<List<Object>, Bucket>> index = new LinkedHashMap<>();
    private final Map<String, JsonNode> relations = new LinkedHashMap<>();
    private final Map<String, Set<List<Object>>> grains = new HashMap<>();
    private final Map<String, ReportFormula> formulas = new LinkedHashMap<>();
    private final Map<String, String> references = new LinkedHashMap<>();
    private final Map<String, ReportFormula> detailFormulas = new LinkedHashMap<>();
    private final String master;
    private final List<String> keys;
    private final int maxGroups;

    DatasetReducer(ReportCompiler.Plan plan, int maxGroups) {
        this.maxGroups = maxGroups;
        master = plan.steps().getLast().spec().at("/layout/dataset").asText();
        var policy = plan.steps().getLast().spec().path("policy");
        var join = new ArrayList<String>();
        for (var step : plan.steps()) {
            var n = step.spec();
            switch (step.op()) {
                case READ -> metrics.put(n.path("id").asText(), new ArrayList<>());
                case MEASURE -> {
                    if ("derived".equals(n.path("kind").asText())) {
                        formulas.put(
                                n.path("id").asText(), new ReportFormula(n.path("expr"), policy));
                        break;
                    }
                    metrics.get(n.path("dataset").asText()).add(n);
                }
                case GROUP -> {
                    String ds = n.path("dataset").asText();
                    check(relations.put(ds, n) == null, "MULTIPLE_RELATION_GRAINS");
                    var tuple = names(n.path("keys"), "master");
                    if (join.isEmpty()) join.addAll(tuple);
                    check(join.equals(tuple), "INCOMPATIBLE_GRAINS");
                }
                case CELL -> {
                    var content = n.path("content");
                    var id = n.path("id").asText();
                    if ("detailAggregate".equals(content.path("kind").asText()))
                        references.put(id, content.path("measure").asText());
                    if ("formula".equals(content.path("kind").asText())
                            && direct(content.path("expr")))
                        detailFormulas.put(id, new ReportFormula(content.path("expr"), policy));
                }
                default -> {}
            }
        }
        if (join.isEmpty()) {
            // A stand-alone repeating master has no detail joins to supply its group keys.
            Map<String, String> anchors = new HashMap<>();
            for (var step : plan.steps())
                if (step.op() == ReportCompiler.Op.CELL) {
                    var n = step.spec();
                    if ("bandMember".equals(n.at("/content/kind").asText()))
                        anchors.put(n.path("id").asText(), n.at("/content/field").asText());
                }
            for (var step : plan.steps())
                if (step.op() == ReportCompiler.Op.BAND) {
                    var band = step.spec();
                    if (!band.has("relation")) join.add(anchors.get(band.path("anchor").asText()));
                }
        }
        keys = List.copyOf(join);
        metrics.forEach(
                (id, ms) -> {
                    totals.put(id, new Bucket(ms));
                    grains.put(id, new HashSet<>());
                    index.put(id, new LinkedHashMap<>());
                });
    }

    List<JsonNode> measures(String id) {
        return metrics.get(id);
    }

    boolean detail(String id) {
        return relations.containsKey(id);
    }

    // Resolve each level against the same governed source. Ratios, distinct counts and
    // averages cannot be combined from scalar leaf values.
    List<String> subtotalKeys(String id) {
        if (id.equals(master)) return keys;
        if (!detail(id)) return List.of();
        return names(relations.get(id).path("keys"), "detail");
    }

    void exact(
            String id,
            Map<String, BigDecimal> total,
            Map<List<Object>, Map<String, BigDecimal>> groups) {
        var buckets = index.get(id);
        check(buckets.keySet().equals(groups.keySet()), "METRIC_GROUP_MISMATCH");
        totals.get(id).exact = total;
        groups.forEach((key, values) -> buckets.get(key).exact = values);
    }

    static List<Object> key(Map<String, Object> row, List<String> fields) {
        var result = fields.stream().map(row::get).toList();
        check(result.stream().noneMatch(Objects::isNull), "NULL_KEY");
        return result;
    }

    void accept(String id, List<String> grain, Map<String, Object> row) {
        checkGrain(id, grain, row);
        aggregate(id, row);
    }

    void checkGrain(String id, List<String> grain, Map<String, Object> row) {
        check(grains.get(id).add(key(row, grain)), "DUPLICATE_GRAIN");
    }

    void aggregate(String id, Map<String, Object> row) {
        var rel = relations.get(id);
        if (rel == null && !master.equals(id) || keys.isEmpty()) {
            totals.get(id).add(row);
            return;
        }
        var tuple = key(row, rel == null ? keys : names(rel.path("keys"), "detail"));
        if (rel != null && !index.get(master).containsKey(tuple)) {
            check("ignore".equals(rel.path("orphans").asText()), "ORPHAN_DETAIL");
            return;
        }
        var map = index.get(id);
        var bucket = map.computeIfAbsent(tuple, k -> new Bucket(metrics.get(id)));
        check(map.size() <= maxGroups, "GROUP_LIMIT");
        if (rel != null && "oneToOne".equals(rel.path("cardinality").asText()))
            check(bucket.rows == 0, "CARDINALITY");
        bucket.add(row);
        totals.get(id).add(row);
    }

    Map<String, BigDecimal> level(String id, List<String> fields, List<Object> key, Bucket bucket) {
        var total = totals.get(id);
        if (fields.isEmpty()) return total.finish();
        if (total.exact == null) return bucket.finish();
        if (fields.equals(subtotalKeys(id))) return index.get(id).get(key).finish();
        // Do not fold scalar AVG, distinct counts or ratios across unsupported partitions.
        check(bucket.rows == 1, "METRIC_GRAIN");
        return bucket.finish();
    }

    private boolean direct(JsonNode n) {
        if (n.path("spill").asBoolean() || "array".equals(n.path("kind").asText())) return false;
        if (n.has("cell"))
            return references.containsKey(n.path("cell").asText())
                    || detailFormulas.containsKey(n.path("cell").asText());
        if (n.has("over") || "lookup".equals(n.path("kind").asText())) return false;
        for (var child : n) if (!direct(child)) return false;
        return true;
    }

    void calculate(Map<String, BigDecimal> values, boolean details) {
        var scope =
                new ReportFormula.Scope() {
                    public BigDecimal measure(String id) {
                        return values.get(id);
                    }

                    public List<BigDecimal> resolve(JsonNode selection) {
                        String id = selection.path("cell").asText();
                        return Collections.singletonList(
                                values.get(references.getOrDefault(id, "cell/" + id)));
                    }
                };
        formulas.forEach((id, f) -> values.put(id, f.evaluate(scope)));
        if (details) detailFormulas.forEach((id, f) -> values.put("cell/" + id, f.evaluate(scope)));
    }

    private void mergeRelated(Map<String, BigDecimal> row, List<Object> key) {
        relations.forEach(
                (ds, rel) -> {
                    var bucket = index.get(ds).get(key);
                    if (bucket != null) row.putAll(bucket.finish());
                    else
                        for (var m : metrics.get(ds))
                            row.put(
                                    m.path("id").asText(),
                                    "zero".equals(rel.path("empty").asText())
                                            ? BigDecimal.ZERO
                                            : null);
                });
    }

    // A sheet may project master cells at a finer grain than the relation.
    // Join only exact tuples and the independently computed grand totals.
    void calculateCell(
            String dataset, List<String> fields, List<Object> key, Map<String, BigDecimal> row) {
        if (master.equals(dataset) && !relations.isEmpty()) {
            if (fields.isEmpty()) {
                relations.keySet().forEach(ds -> row.putAll(totals.get(ds).finish()));
            } else if (fields.size() == keys.size() && fields.containsAll(keys)) {
                mergeRelated(
                        row, keys.stream().map(field -> key.get(fields.indexOf(field))).toList());
            }
        }
        calculate(row, false);
    }

    Result finish() {
        var result = new LinkedHashMap<String, BigDecimal>();
        totals.values().forEach(t -> result.putAll(t.finish()));
        calculate(result, true);
        var groups = new ArrayList<Group>();
        if (!keys.isEmpty())
            index.get(master)
                    .forEach(
                            (key, value) -> {
                                var row = value.finish();
                                mergeRelated(row, key);
                                calculate(row, true);
                                groups.add(new Group(key, row));
                            });
        return new Result(result, groups);
    }
}

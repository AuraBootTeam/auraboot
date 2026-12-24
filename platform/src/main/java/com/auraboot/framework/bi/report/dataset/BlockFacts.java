package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Request-local projections only. Never serialized in the API or checkpoint. */
public final class BlockFacts {
    private final Map<String, List<Map<String, Object>>> rows = new LinkedHashMap<>();
    private final DatasetReducer reducer;
    private final List<JsonNode> blocks = new ArrayList<>();
    private final Map<String, Object> params;

    private final Map<String, SemanticLevels> exact = new HashMap<>();

    SemanticLevels levels(String dataset, List<String> grain) {
        var levels = projections(blocks, dataset, grain);
        exact.put(dataset, levels);
        return levels;
    }

    static SemanticLevels projections(List<JsonNode> blocks, String dataset, List<String> grain) {
        var levels = new LinkedHashSet<List<String>>();
        for (var block : blocks) {
            if (!dataset.equals(block.path("dataset").asText())) continue;
            switch (block.path("kind").asText()) {
                case "groupedTable" -> {
                    var keys = names(block.path("groups"), "field");
                    for (int i = 1; i <= keys.size(); i++)
                        levels.add(List.copyOf(keys.subList(0, i)));
                }
                case "crossTab" -> {
                    var rows = names(block.path("rows"), null);
                    var cols = names(block.path("columns"), null);
                    levels.add(rows);
                    levels.add(cols);
                    var both = new ArrayList<>(rows);
                    both.addAll(cols);
                    levels.add(both);
                }
                case "chart" -> levels.add(List.of(block.path("category").asText()));
            }
        }
        return new SemanticLevels(levels, grain);
    }

    private final AnalysisOrder ordering;

    public boolean ordered() {
        return !ordering.axes().isEmpty();
    }

    private int work = 2500000;
    private DatasetEngine.Preview preview;

    public BlockFacts(ReportCompiler.Plan plan, Map<String, Object> params) {
        ordering = AnalysisOrder.from(plan.steps().getLast().spec());
        this.params = params;
        reducer = new DatasetReducer(plan, DatasetReader.GROUP_CAP);
        Map<String, JsonNode> byId = new HashMap<>();
        for (var step : plan.steps()) {
            if (step.op() == ReportCompiler.Op.READ)
                rows.put(step.spec().path("id").asText(), new ArrayList<>());
            if (step.op() == ReportCompiler.Op.BLOCK) byId.put(step.id(), step.spec());
        }
        for (var key : plan.steps().getLast().spec().at("/layout/blockOrder"))
            blocks.add(Objects.requireNonNull(byId.get(key.asText())));
    }

    /** The explorer accepts only the plan produced by the pivot editor. */
    public static void requireExploration(JsonNode doc) {
        check(doc != null && doc.path("datasets").size() == 1
                && "block".equals(doc.at("/layout/kind").asText())
                && doc.at("/layout/blocks").size() == 1
                && !doc.has("panel")
                && !doc.has("fill") && !doc.has("charts") && !doc.has("stage")
                && !doc.has("readerView") && !doc.has("execution"), "EXPLORATION_SCOPE");
        var ds = doc.at("/datasets/0");
        var block = doc.at("/layout/blocks/0");
        check(Set.of("shared", "model").contains(ds.at("/source/kind").asText())
                && Set.of("groupedTable", "crossTab").contains(block.path("kind").asText())
                && doc.path("measures").size() <= 8
                && previewAxes(block).size() + doc.path("measures").size() <= 10, "EXPLORATION_SOURCE");
        var parameters = new HashSet<String>();
        for (var param : doc.path("parameters")) {
            check("text".equals(param.path("kind").asText()) && "user".equals(param.path("input").asText())
                    && param.path("multiple").asBoolean() && param.path("required").asBoolean()
                    && param.size() == 6 && param.path("id").asText().matches("screenSelection[0-9]+"),
                    "EXPLORATION_PARAMETER");
            parameters.add(param.path("id").asText());
        }
        for (var filter : ds.path("filters"))
            check("literal".equals(filter.at("/value/kind").asText())
                    || ("in".equals(filter.path("operator").asText())
                        && parameters.contains(filter.at("/value/param").asText())), "EXPLORATION_FILTER");
        for (var measure : doc.path("measures"))
            check(!measure.has("metricCode") && Set.of("aggregate", "derived", "countRows")
                    .contains(measure.path("kind").asText()), "EXPLORATION_MEASURE");
    }

    public List<JsonNode> blocks() {
        return List.copyOf(blocks);
    }

    public String argument(JsonNode value) {
        Object v =
                value.has("param")
                        ? params.get(value.path("param").asText())
                        : value.path("value").asText();
        check(v != null && !v.toString().isBlank(), "BARCODE_VALUE");
        return v.toString();
    }

    void attach(DatasetEngine.Preview data) {
        preview = data;
    }

    /** Ordered tuple used by the interactive preview of a single table or chart. */
    public static List<String> previewAxes(JsonNode block) {
        return switch (block.path("kind").asText()) {
            case "chart" -> List.of(block.path("category").asText());
            case "groupedTable" -> names(block.path("groups"), "field");
            case "crossTab" -> {
                var fields = new ArrayList<>(names(block.path("rows"), null));
                fields.addAll(names(block.path("columns"), null));
                yield fields;
            }
            default -> List.of();
        };
    }

    public DatasetEngine.Preview preview() {
        return preview;
    }

    public void add(String id, Map<String, Object> row) {
        rows.get(id).add(row);
    }

    public List<Map<String, Object>> rows(String id) {
        check(rows.containsKey(id), "BLOCK_DATASET");
        return rows.get(id);
    }

    public Map<List<Object>, Map<String, BigDecimal>> groups(String id, List<String> fields) {
        var buckets = new LinkedHashMap<List<Object>, DatasetReducer.Bucket>();
        var measures = reducer.measures(id);
        if (fields.isEmpty()) buckets.put(List.of(), new DatasetReducer.Bucket(measures));
        for (var row : rows(id)) {
            work -= 1 + fields.size() + measures.size();
            check(work >= 0, "BLOCK_BUDGET");
            var key = fields.stream().map(row::get).toList();
            buckets.computeIfAbsent(key, k -> new DatasetReducer.Bucket(measures)).add(row);
            check(buckets.size() <= DatasetReader.GROUP_CAP, "GROUP_LIMIT");
        }
        var levels = exact.get(id);
        var projection = levels == null ? null : levels.resolve(fields, buckets.keySet());
        var output = new LinkedHashMap<List<Object>, Map<String, BigDecimal>>();
        buckets.forEach(
                (key, b) -> {
                    if (projection != null) b.exact = projection.get(key);
                    var values = b.finish();
                    if (preview != null && fields.isEmpty()) values.putAll(preview.totals());
                    else {
                        check(
                                projection != null
                                        || b.rows <= 1
                                        || measures.stream().noneMatch(m -> m.has("metricCode")),
                                "METRIC_GRAIN");
                        reducer.calculate(values, false);
                    }
                    output.put(key, values);
                });
        if (ordered() && fields.equals(ordering.axes())) {
            var ranked = new LinkedHashMap<List<Object>, Map<String, BigDecimal>>();
            for (var key : ordering.select(output.keySet(), output)) ranked.put(key, output.get(key));
            return ranked;
        }
        return output;
    }
}

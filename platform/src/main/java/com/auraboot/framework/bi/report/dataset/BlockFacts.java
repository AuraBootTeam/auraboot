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

    private int work = 2500000;
    private DatasetEngine.Preview preview;

    public BlockFacts(ReportCompiler.Plan plan, Map<String, Object> params) {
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
        return output;
    }
}

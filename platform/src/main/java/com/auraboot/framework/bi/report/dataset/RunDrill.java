package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;

import java.util.*;

/** Live queries on explicitly displayed semantic measures. Never accept a source from a viewer. */
@Service
@RequiredArgsConstructor
public class RunDrill {
    private final SemanticDrill drill;

    public record RunMetric(String id, String label) {}

    public record RunDrillQuery(String measure, String dimension, Map<String, String> filters) {}

    public record RunDrillResult(
            Map<String, String> labels,
            List<String> available,
            boolean expandable,
            String dimension,
            String total,
            List<SemanticDrill.DrillGroup> groups) {}

    private record Binding(JsonNode measure, JsonNode dataset, Set<String> dimensions) {}

    public List<RunMetric> catalog(JsonNode doc) {
        return bindings(doc).entrySet().stream()
                .map(e -> new RunMetric(e.getKey(), e.getValue().measure().path("label").asText()))
                .toList();
    }

    public RunDrillResult query(JsonNode doc, Map<String, JsonNode> supplied, RunDrillQuery query) {
        require(
                query != null && query.filters() != null && query.measure() != null,
                422,
                "DRILL_INPUT");
        var binding = bindings(doc).get(query.measure());
        if (binding == null) throw new Problem(422, "DRILL_MEASURE");
        var ds = binding.dataset();
        var source = ds.path("source");
        var measure = binding.measure();
        var params =
                DatasetValues.parameters(
                        doc.path("parameters"), supplied == null ? Map.of() : supplied);
        var conditions = DatasetValues.filters(ds, params);
        var fixed =
                DatasetReader.semanticFilters(
                        DatasetValues.names(ds.path("grain"), null), conditions);
        var visible = new LinkedHashSet<>(binding.dimensions());
        for (var predicate : conditions)
            if ("eq".equals(predicate.op())) visible.remove(predicate.field());
        var input =
                new SemanticDrill.DrillRequest(
                        source.path("modelCode").asText(),
                        source.path("version").asText(),
                        measure.path("metricCode").asText(),
                        measure.path("version").asText(),
                        query.filters(),
                        query.dimension());
        var level = drill.aggregate(input, visible, fixed);
        var labels = new LinkedHashMap<String, String>();
        for (var field : ds.path("fields")) {
            var id = field.path("id").asText();
            if (visible.contains(id)) labels.put(id, field.path("label").asText());
        }
        return new RunDrillResult(
                labels,
                level.available(),
                level.expandable(),
                level.dimension(),
                level.total(),
                level.groups());
    }

    private static Map<String, Binding> bindings(JsonNode doc) {
        var out = new LinkedHashMap<String, Binding>();
        for (var ds : doc.path("datasets")) {
            if (!"semantic".equals(ds.at("/source/kind").asText())) continue;
            var dataset = ds.path("id").asText();
            var shown = new HashSet<String>();
            var fields = new LinkedHashSet<String>();
            for (var block : doc.at("/layout/blocks")) {
                if (!dataset.equals(block.path("dataset").asText())) continue;
                shown.addAll(DatasetValues.names(block.path("measures"), null));
                shown.addAll(DatasetValues.names(block.path("series"), "measure"));
                if (block.path("grandTotal").asBoolean())
                    shown.addAll(DatasetValues.names(block.path("totals"), null));
                fields.add(block.path("category").asText());
                fields.addAll(DatasetValues.names(block.path("groups"), "field"));
                fields.addAll(DatasetValues.names(block.path("rows"), null));
                for (var col : block.path("columns")) {
                    if (col.isTextual()) fields.add(col.asText());
                    else fields.add(col.path("field").asText());
                }
            }
            for (var sheet : WorkbookGrid.ordered(doc)) {
                var layout = sheet.path("layout");
                if (!dataset.equals(layout.path("dataset").asText())) continue;
                for (var cell : layout.path("cells")) {
                    var content = cell.path("content");
                    switch (content.path("kind").asText()) {
                        case "dimension" -> fields.add(content.path("field").asText());
                        case "measure" -> shown.add(content.path("measure").asText());
                    }
                }
            }
            fields.retainAll(DatasetValues.names(ds.path("grain"), null));
            for (var m : doc.path("measures")) {
                var id = m.path("id").asText();
                if ("metric".equals(m.path("kind").asText())
                        && dataset.equals(m.path("dataset").asText())
                        && shown.contains(id)) out.put(id, new Binding(m, ds, fields));
            }
        }
        return out;
    }
}

package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.meta.dto.AggregateQueryRequest.FilterConfig;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;

import java.math.BigDecimal;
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

    private record Binding(
            JsonNode measure, JsonNode dataset, Set<String> dimensions, DrillFormula plan) {}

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
        var params =
                DatasetValues.parameters(
                        doc.path("parameters"), supplied == null ? Map.of() : supplied);
        var visible = new LinkedHashSet<>(binding.dimensions());
        var inputs = binding.plan().inputs();
        var conditions = new LinkedHashMap<String, List<FilterConfig>>();
        for (var leaf : inputs) {
            var ds = leaf.dataset();
            var id = ds.path("id").asText();
            var predicates = DatasetValues.filters(ds, params);
            conditions.put(
                    id,
                    DatasetReader.semanticFilters(
                            DatasetValues.names(ds.path("grain"), null), predicates));
            if (leaf.mapping() != null) visible.retainAll(leaf.mapping().keySet());
            for (var p : predicates)
                if ("eq".equals(p.op()))
                    visible.removeIf(key -> p.field().equals(field(leaf, key)));
        }
        var labels = new LinkedHashMap<String, String>();
        for (var field : binding.dataset().path("fields")) {
            var id = field.path("id").asText();
            if (visible.contains(id)) labels.put(id, field.path("label").asText());
        }

        var totals = new HashMap<String, BigDecimal>();
        var members = new LinkedHashMap<String, Map<String, BigDecimal>>();
        List<String> available = null;
        boolean expandable = true;
        for (var leaf : inputs) {
            var source = leaf.dataset().path("source");
            var measure = leaf.measure();
            var id = measure.path("id").asText();
            var fields = new LinkedHashSet<String>();
            for (var key : visible) fields.add(field(leaf, key));
            var filters = new LinkedHashMap<String, String>();
            query.filters()
                    .forEach(
                            (key, value) ->
                                    filters.put(translate(leaf, visible, key, false), value));
            var input =
                    new SemanticDrill.DrillRequest(
                            source.path("modelCode").asText(),
                            source.path("version").asText(),
                            measure.path("metricCode").asText(),
                            measure.path("version").asText(),
                            filters,
                            translate(leaf, visible, query.dimension(), false));
            var result =
                    drill.aggregate(
                            input, fields, conditions.get(leaf.dataset().path("id").asText()));
            totals.put(id, decimal(result.total()));
            var options =
                    result.available().stream()
                            .map(k -> translate(leaf, visible, k, true))
                            .toList();
            if (available == null) available = new ArrayList<>(options);
            else available.retainAll(options);
            expandable &= result.expandable();
            var seen = new HashSet<String>();
            for (var row : result.groups()) {
                require(seen.add(row.member()), 422, "DRILL_ALIGNMENT");
                members.computeIfAbsent(row.member(), k -> new HashMap<>())
                        .put(id, decimal(row.value()));
            }
            require(seen.equals(members.keySet()), 422, "DRILL_ALIGNMENT");
        }
        var groups = new ArrayList<SemanticDrill.DrillGroup>();
        members.forEach(
                (key, values) -> {
                    require(values.size() == inputs.size(), 422, "DRILL_ALIGNMENT");
                    groups.add(new SemanticDrill.DrillGroup(key, binding.plan().evaluate(values)));
                });
        return new RunDrillResult(
                labels,
                available,
                expandable && !available.isEmpty(),
                query.dimension(),
                binding.plan().evaluate(totals),
                groups);
    }

    private static BigDecimal decimal(String value) {
        return value == null ? null : new BigDecimal(value);
    }

    private static String field(DrillFormula.Leaf leaf, String name) {
        return leaf.mapping() == null ? name : leaf.mapping().get(name);
    }

    private static String translate(
            DrillFormula.Leaf leaf, Set<String> visible, String name, boolean reverse) {
        if (name == null || leaf.mapping() == null) return name;
        for (var key : visible) {
            String local = field(leaf, key);
            String from = reverse ? local : key;
            if (name.equals(from) || name.startsWith(from + "__"))
                return (reverse ? key : local) + name.substring(from.length());
        }
        throw new Problem(422, "SEMANTIC_DIMENSION");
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
                if (!dataset.equals(m.path("dataset").asText()) || !shown.contains(id)) continue;
                var plan = DrillFormula.plan(doc, m);
                if (plan != null) out.put(id, new Binding(m, ds, fields, plan));
            }
        }
        return out;
    }
}

package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;
import java.util.function.Consumer;

/** Live document links, never embedded in cached plots, printed pages or exported files. */
public final class DrillRecords {
    private DrillRecords() {}

    public static List<Map<String, Object>> page(
            JsonNode doc, Map<String, JsonNode> supplied, JsonNode ref, int page,
            DatasetReader reader, Consumer<JsonNode> checkProjection) {
        boolean chart = ref.has("chart");
        require(chart != ref.has("sheet") && ref.path("path").isArray()
                && page > 0 && page <= 250, 422, "DRILL_INPUT");
        JsonNode spec;
        String dataset;
        if (chart) {
            spec = find(doc.path("charts"), ref.path("chart"));
            dataset = spec.path("dataset").asText();
            require(!ref.has("minimum") && !ref.has("maximum"), 422, "DRILL_INPUT");
        } else {
            var sheets = WorkbookGrid.ordered(doc);
            int i = ref.path("sheet").asInt(-1);
            require(ref.path("sheet").isInt() && i >= 0 && i < sheets.size(), 422, "DRILL_INPUT");
            var layout = sheets.get(i).path("layout");
            spec = layout.path("analysis");
            require(!spec.path("details").isEmpty(), 422, "NO_RECORD_SOURCE");
            dataset = layout.path("dataset").asText();
        }
        var ds = find(doc.path("datasets"), com.fasterxml.jackson.databind.node.TextNode.valueOf(dataset));
        require("model".equals(ds.at("/source/kind").asText()), 422, "NO_RECORD_SOURCE");
        checkProjection.accept(ds);
        var levels = DatasetValues.names(spec.path("levels"), null);
        var path = ref.path("path");
        require(!levels.isEmpty() && path.size() <= levels.size(), 422, "DRILL_INPUT");
        path.forEach(k -> require(k.isTextual() || k.isNull(), 422, "DRILL_INPUT"));
        var fields = new LinkedHashSet<>(levels);
        if (!chart) fields.addAll(DatasetValues.names(spec.path("details"), null));
        String metric = spec.path(chart ? "field" : "amount").asText(null);
        if (metric != null) fields.add(metric);
        var labels = new LinkedHashMap<String, String>();
        ds.path("fields").forEach(f -> labels.put(f.path("id").asText(), f.path("label").asText()));
        require(labels.keySet().containsAll(fields), 422, "DRILL_INPUT");
        var min = GridAnalysis.limit(ref.path("minimum").asText(null));
        var max = GridAnalysis.limit(ref.path("maximum").asText(null));
        var params = DatasetValues.parameters(doc.path("parameters"), supplied == null ? Map.of() : supplied);
        var ids = new IdentityHashMap<Map<String, Object>, String>();
        var rows = reader.documentRows(ds, params, ids, Math.min(5000, 1000000 / labels.size()));
        return rows.stream()
                .filter(row -> matches(row, levels, path, metric, min, max))
                .sorted(Comparator.comparing(ids::get))
                .skip((page - 1L) * 20)
                .limit(20)
                .map(row -> {
                    var result = new LinkedHashMap<String, Object>();
                    result.put("pid", ids.get(row));
                    result.put("_model", ds.at("/source/modelCode").asText());
                    result.put("cells", fields.stream().map(f -> Arrays.asList(labels.get(f), text(row.get(f)))).toList());
                    return (Map<String, Object>) result;
                }).toList();
    }

    private static JsonNode find(JsonNode entries, JsonNode id) {
        require(id.isTextual(), 422, "DRILL_INPUT");
        for (var entry : entries) if (entry.path("id").equals(id)) return entry;
        throw new com.auraboot.framework.bi.report.runtime.RunProtocol.Problem(422, "DRILL_INPUT");
    }

    private static String text(Object value) {
        return value instanceof BigDecimal number ? number.toPlainString() : Objects.toString(value, null);
    }

    static boolean matches(Map<String, Object> row, List<String> levels, JsonNode path,
            String metric, BigDecimal min, BigDecimal max) {
        for (int i = 0; i < path.size(); i++)
            if (!Objects.equals(text(row.get(levels.get(i))), path.get(i).asText(null))) return false;
        if (min == null && max == null) return true;
        Object raw = metric == null ? BigDecimal.ONE : row.get(metric);
        if (raw == null) return false;
        var v = new BigDecimal(raw.toString());
        return (min == null || min.compareTo(v) <= 0) && (max == null || max.compareTo(v) >= 0);
    }
}

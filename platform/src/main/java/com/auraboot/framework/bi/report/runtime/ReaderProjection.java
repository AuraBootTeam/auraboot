package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.dataset.BlockFacts;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Display-only axes and ordinal metrics from the current reader's execution. */
public record ReaderProjection(
        String view, String sort, int top, int rank, int split,
        List<String> labels, List<DisplayMetric> metrics,
        Map<String, BigDecimal> totals, List<DisplayGroup> groups) {

    public record DisplayMetric(String label, String kind, int scale, boolean additive) {}

    public record DisplayGroup(List<Object> key, Map<String, BigDecimal> values) {}

    static void validate(JsonNode doc) {
        if (!doc.has("readerView")) return;
        var block = doc.at("/layout/blocks/0");
        var axes = BlockFacts.previewAxes(block);
        int count = block.path("measures").size();
        require(doc.at("/layout/blocks").size() == 1 && doc.path("datasets").size() == 1
                        && Set.of("groupedTable", "crossTab").contains(block.path("kind").asText())
                        && !doc.has("fill") && doc.path("parameters").isEmpty()
                        && !axes.isEmpty() && axes.size() + count <= 10 && count <= 8
                        && doc.at("/readerView/rank").asInt() < count,
                422, "VIEW_SOURCE");
    }

    static ReaderProjection project(JsonNode doc, BlockFacts facts) {
        var settings = doc.path("readerView");
        if (settings.isMissingNode()) return null;
        validate(doc);
        var block = facts.blocks().getFirst();
        var axes = BlockFacts.previewAxes(block);
        var dataset = doc.at("/datasets/0");
        var labels = new ArrayList<String>();
        for (String axis : axes) labels.add(named(dataset.path("fields"), axis).path("label").asText());
        var metrics = new ArrayList<DisplayMetric>();
        var ids = new ArrayList<String>();
        for (var ref : block.path("measures")) {
            var def = named(doc.path("measures"), ref.asText());
            ids.add(ref.asText());
            metrics.add(new DisplayMetric(def.path("label").asText(), def.at("/format/kind").asText(),
                    def.at("/format/scale").asInt(2),
                    "countRows".equals(def.path("kind").asText())
                            || ("aggregate".equals(def.path("kind").asText())
                                    && Set.of("sum", "count").contains(def.path("op").asText()))));
        }
        var rows = facts.groups(dataset.path("id").asText(), axes);
        return new ReaderProjection(settings.path("view").asText(), settings.path("sort").asText(),
                settings.path("top").asInt(), settings.path("rank").asInt(),
                block.has("rows") ? block.path("rows").size() : axes.size(), labels, metrics,
                select(ids, facts.preview().totals()), rows.entrySet().stream()
                        .map(e -> new DisplayGroup(e.getKey(), select(ids, e.getValue()))).toList());
    }

    static Map<String, BigDecimal> select(List<String> ids, Map<String, BigDecimal> values) {
        var selected = new LinkedHashMap<String, BigDecimal>();
        for (int i = 0; i < ids.size(); i++) selected.put("m" + i, values.get(ids.get(i)));
        return selected;
    }

    private static JsonNode named(JsonNode defs, String id) {
        for (var def : defs) if (id.equals(def.path("id").asText())) return def;
        throw new IllegalArgumentException("VIEW_FIELD");
    }
}

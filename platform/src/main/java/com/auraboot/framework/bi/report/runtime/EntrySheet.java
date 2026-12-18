package com.auraboot.framework.bi.report.runtime;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/**
 * A sparse entry template. Never pass the report definition, data cells or expressions to the
 * reader.
 */
public record EntrySheet(
        String name, List<Double> widths, List<Double> heights, List<EntrySlot> slots) {
    public record EntrySlot(
            int row,
            int column,
            int rows,
            int columns,
            String anchor,
            String caption,
            JsonNode style) {}

    static List<EntrySheet> describe(JsonNode doc) {
        var anchors = new HashSet<String>();
        for (var table : doc.at("/fill/tables"))
            for (var column : table.path("columns"))
                if (column.has("cell")) anchors.add(column.path("cell").asText());
        if (anchors.isEmpty()) return List.of();
        var styles = new HashMap<String, JsonNode>();
        for (var style : doc.path("styles")) styles.put(style.path("id").asText(), style);
        var sheets = new ArrayList<EntrySheet>();
        for (var sheet : WorkbookGrid.ordered(doc)) {
            var grid = sheet.path("layout");
            var widths = new ArrayList<Double>();
            var heights = new ArrayList<Double>();
            var x = new HashMap<String, Integer>();
            var y = new HashMap<String, Integer>();
            for (var col : grid.path("columns")) {
                x.put(col.path("id").asText(), widths.size());
                widths.add(col.path("widthMm").asDouble());
            }
            for (var row : grid.path("rows")) {
                y.put(row.path("id").asText(), heights.size());
                heights.add(row.path("heightMm").asDouble());
            }
            var merges = new HashMap<String, JsonNode>();
            for (var merge : grid.path("merges")) merges.put(merge.path("anchor").asText(), merge);
            var slots = new ArrayList<EntrySlot>();
            boolean bound = false;
            for (var cell : grid.path("cells")) {
                String id = cell.path("id").asText();
                boolean input = anchors.contains(id);
                if (!input
                        && (!"text".equals(cell.at("/content/kind").asText()) || cell.has("rules")))
                    continue;
                bound |= input;
                var merge = merges.get(id);
                slots.add(
                        new EntrySlot(
                                y.get(cell.path("row").asText()),
                                x.get(cell.path("column").asText()),
                                merge == null ? 1 : merge.path("rowSpan").asInt(),
                                merge == null ? 1 : merge.path("columnSpan").asInt(),
                                input ? id : null,
                                input ? null : cell.at("/content/text").asText(),
                                styles.get(cell.path("style").asText())));
            }
            if (bound)
                sheets.add(
                        new EntrySheet(grid.at("/sheet/name").asText(""), widths, heights, slots));
        }
        return sheets;
    }
}

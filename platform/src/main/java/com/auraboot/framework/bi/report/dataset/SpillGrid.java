package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.auraboot.framework.bi.report.compiler.GridIndex;
import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.math.BigDecimal;
import java.util.*;

/** Use virtual ids for output cells. No spill children are stored in the authored document. */
public final class SpillGrid {
    private final GridIndex grid;
    private final Set<String> merged = new HashSet<>();
    private final Set<Long> occupied = new HashSet<>();
    private final int height, width;

    private static long slot(int row, int col) {
        return ((long) row << 32) | col;
    }

    SpillGrid(JsonNode layout, Iterable<JsonNode> cells, GridIndex grid) {
        this.grid = grid;
        height = layout.path("rows").size();
        width = layout.path("columns").size();
        for (var cell : cells) {
            String id = cell.path("id").asText();
            occupied.add(slot(grid.row(id), grid.column(id)));
        }
        for (var merge : layout.path("merges")) {
            String id = merge.path("anchor").asText();
            merged.add(id);
            int r = grid.row(id), c = grid.column(id);
            for (int y = 0; y < merge.path("rowSpan").asInt(); y++)
                for (int x = 0; x < merge.path("columnSpan").asInt(); x++)
                    occupied.add(slot(r + y, c + x));
        }
    }

    void place(String id, Lookup.Table table, List<Cell> out) {
        int r = grid.row(id), c = grid.column(id);
        check(!merged.contains(id), "SPILL_BLOCKED");
        check(!table.values().isEmpty(), "ARRAY_EMPTY");
        check(r + table.rows() <= height && c + table.columns() <= width, "SPILL_BOUNDS");
        for (int i = 1; i < table.values().size(); i++) {
            int y = i / table.columns(), x = i % table.columns();
            check(occupied.add(slot(r + y, c + x)), "SPILL_BLOCKED");
            Object value = table.values().get(i);
            String raw =
                    value instanceof BigDecimal n
                            ? ReportCalendar.decimal(n)
                            : Objects.toString(value, null);
            out.add(new Cell(id + "#" + y + "#" + x, List.of(), List.of(), raw));
        }
    }

    public static JsonNode materialize(JsonNode source, List<Cell> values) {
        if (values.stream().noneMatch(v -> v.id().contains("#"))) return source;
        ObjectNode doc = source.deepCopy();
        var extras = new HashMap<String, List<Cell>>();
        for (var v : values)
            if (v.id().contains("#"))
                extras.computeIfAbsent(v.id().split("#")[0], k -> new ArrayList<>()).add(v);
        for (var sheet : WorkbookGrid.ordered(doc)) {
            var layout = (ObjectNode) sheet.path("layout");
            var cells = layout.withArray("cells");
            var index = new GridIndex(layout, cells);
            for (int i = cells.size() - 1; i >= 0; i--) {
                var anchor = cells.get(i);
                var id = anchor.path("id").asText();
                for (var v : extras.getOrDefault(id, List.of())) {
                    var parts = v.id().split("#");
                    int row = index.row(id) + Integer.parseInt(parts[1]),
                            column = index.column(id) + Integer.parseInt(parts[2]);
                    ObjectNode child = anchor.deepCopy();
                    child.put("id", v.id())
                            .put("row", layout.path("rows").get(row).path("id").asText())
                            .put("column", layout.path("columns").get(column).path("id").asText());
                    child.remove("rules");
                    child.putObject("content")
                            .put(
                                    "kind",
                                    v.value() != null && v.value().matches("-?[0-9]+(?:[.][0-9]+)?")
                                            ? "number"
                                            : "text");
                    cells.add(child);
                }
            }
        }
        return doc;
    }
}

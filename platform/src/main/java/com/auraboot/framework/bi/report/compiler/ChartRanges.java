package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/** Resolve a one-dimensional vector using sheet-local coordinates, in template order. */
public final class ChartRanges {
    private record Pos(int sheet, int row, int col) {}

    private final Map<String, Pos> coordinates = new HashMap<>();
    private final Map<Pos, String> ids = new HashMap<>();

    public ChartRanges(JsonNode doc) {
        int n = 0;
        for (var tab : WorkbookGrid.ordered(doc)) {
            var grid = tab.path("layout");
            var rows = index(grid.path("rows"));
            var columns = index(grid.path("columns"));
            for (var cell : grid.path("cells")) {
                var id = cell.path("id").asText();
                var p =
                        new Pos(
                                n,
                                rows.getOrDefault(cell.path("row").asText(), -1),
                                columns.getOrDefault(cell.path("column").asText(), -1));
                coordinates.put(id, p);
                ids.put(p, id);
            }
            n++;
        }
    }

    private Map<String, Integer> index(JsonNode tracks) {
        var out = new HashMap<String, Integer>();
        for (var t : tracks) out.put(t.path("id").asText(), out.size());
        return out;
    }

    public List<String> vector(String start, String end) {
        var a = coordinates.get(start);
        var b = coordinates.get(end);
        require(
                a != null
                        && b != null
                        && a.sheet == b.sheet
                        && a.row <= b.row
                        && a.col <= b.col
                        && (a.row == b.row || a.col == b.col),
                "CHART_RANGE",
                "/layout/cells/chart");
        var result = new ArrayList<String>();
        for (int i = 0; i <= b.row - a.row + b.col - a.col; i++) {
            var id =
                    ids.get(
                            new Pos(
                                    a.sheet,
                                    Math.min(b.row, a.row + i),
                                    Math.min(b.col, a.col + i)));
            require(id != null && i < 80, "CHART_RANGE", "/layout/cells/chart");
            result.add(id);
        }
        return result;
    }

    void validate(JsonNode cells) {
        for (var cell : cells)
            if (cell.has("chart")) {
                var chart = cell.path("chart");
                String cat = chart.path("category").asText();
                int size = vector(cat, chart.path("categoryEnd").asText(cat)).size();
                if (chart.has("titleCell"))
                    require(
                            coordinates.containsKey(chart.path("titleCell").asText()),
                            "CHART_TITLE",
                            "/layout/cells/chart");
                for (var s : chart.path("series")) {
                    String from = s.path("source").asText();
                    require(
                            vector(from, s.path("end").asText(from)).size() == size,
                            "CHART_LENGTH",
                            "/layout/cells/chart");
                }
            }
    }
}

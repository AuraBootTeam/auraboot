package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/**
 * Template coordinates, independent of physical page offsets. Region zero is the surrounding form.
 */
public final class GridRegions {
    public record Frame(int top, int bottom, int left, int right, int lanes, boolean across) {
        boolean intersects(int a, int b, int x, int y) {
            return top <= b && bottom >= a && left <= y && right >= x;
        }

        boolean ownsRows() {
            return lanes > 1 && top != bottom;
        }

        boolean contains(int r, int c) {
            return intersects(r, r, c, c);
        }
    }

    public final List<Frame> frames = new ArrayList<>();
    private final Map<String, Integer> owners = new HashMap<>();

    public int owner(String id) {
        return owners.getOrDefault(id, 0);
    }

    public GridRegions(JsonNode grid) {
        this(grid, grid.path("cells"));
    }

    GridRegions(JsonNode grid, Iterable<JsonNode> cells) {
        if (!grid.has("regions")) return;
        var rows = new HashMap<String, Integer>();
        var cols = new HashMap<String, Integer>();
        for (var t : grid.path("rows")) rows.put(t.path("id").asText(), rows.size());
        for (var t : grid.path("columns")) cols.put(t.path("id").asText(), cols.size());
        var ids = new HashSet<String>();
        for (var n : grid.path("regions")) {
            String p = "/layout/regions/" + frames.size();
            var f =
                    new Frame(
                            rows.getOrDefault(n.path("firstRow").asText(), -1),
                            rows.getOrDefault(n.path("lastRow").asText(), -1),
                            cols.getOrDefault(n.path("firstColumn").asText(), -1),
                            cols.getOrDefault(n.path("lastColumn").asText(), -1),
                            n.path("lanes").asInt(),
                            n.path("flow").asText().equals("across"));
            require(
                    ids.add(n.path("id").asText())
                            && f.top >= grid.path("repeatHeaderRows").asInt()
                            && f.left >= 0
                            && f.bottom >= f.top
                            && f.right >= f.left
                            && (f.lanes == 1 || f.bottom - f.top < 32),
                    "REGION_BOUNDS",
                    p);
            for (var prior : frames)
                require(
                        !prior.intersects(f.top, f.bottom, f.left, f.right)
                                && (prior.bottom < f.top
                                        || prior.top > f.bottom
                                        || (!prior.ownsRows() && !f.ownsRows())),
                        "REGION_OVERLAP",
                        p);
            for (var b : grid.at("/analytics/bands"))
                require(
                        rows.getOrDefault(b.path("firstRow").asText(), -1) > f.bottom
                                || rows.getOrDefault(b.path("lastRow").asText(), -1) < f.top,
                        "REGION_BAND",
                        p);
            frames.add(f);
        }
        var merges = new HashMap<String, JsonNode>();
        for (var m : grid.path("merges")) merges.put(m.path("anchor").asText(), m);
        for (var cell : cells) {
            String id = cell.path("id").asText();
            int r = rows.getOrDefault(cell.path("row").asText(), -1),
                    c = cols.getOrDefault(cell.path("column").asText(), -1);
            var m = merges.get(id);
            int bottom = r + (m == null ? 1 : m.path("rowSpan").asInt()) - 1,
                    right = c + (m == null ? 1 : m.path("columnSpan").asInt()) - 1;
            for (int i = 0; i < frames.size(); i++) {
                var f = frames.get(i);
                if (f.lanes > 1 && f.top != f.bottom && r <= f.bottom && bottom >= f.top)
                    require(f.contains(r, c) && bottom == r, "LANE_ROW", "/layout/regions/" + i);
                if (!f.intersects(r, bottom, c, right)) continue;
                require(
                        f.contains(r, c) && f.contains(bottom, right),
                        "REGION_MERGE",
                        "/layout/merges");
                owners.put(id, i + 1);
            }
        }
        for (var cell : cells)
            for (var side : cell.path("scope"))
                if (side.has("cell"))
                    require(
                            owner(cell.path("id").asText()) == owner(side.path("cell").asText()),
                            "REGION_PARENT",
                            "/layout/cells");
    }
}

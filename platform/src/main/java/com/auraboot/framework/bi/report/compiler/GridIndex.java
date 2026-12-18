package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/** Sparse template coordinates shared by dependency analysis and instance projection. */
public final class GridIndex {
    private record Track(int region, int position) {}

    private record Slot(int row, int column) {}

    private final Map<String, Slot> slots = new HashMap<>();
    private final NavigableMap<Integer, NavigableMap<Integer, String>> rows = new TreeMap<>();
    private final Map<Track, NavigableMap<Integer, String>> down = new HashMap<>();
    private final Map<Track, NavigableMap<Integer, String>> across = new HashMap<>();
    private final Map<List<String>, List<String>> ranges = new HashMap<>();
    private final GridRegions regions;
    private int budget = 1_000_000;

    public GridIndex(JsonNode layout, Iterable<JsonNode> cells) {
        regions = new GridRegions(layout, cells);
        Map<String, Integer> y = new HashMap<>(), x = new HashMap<>();
        layout.path("rows").forEach(t -> y.put(t.path("id").asText(), y.size()));
        layout.path("columns").forEach(t -> x.put(t.path("id").asText(), x.size()));
        for (var cell : cells) {
            var id = cell.path("id").asText();
            int r = y.get(cell.path("row").asText()), c = x.get(cell.path("column").asText());
            slots.put(id, new Slot(r, c));
            rows.computeIfAbsent(r, k -> new TreeMap<>()).put(c, id);
            var content = cell.path("content");
            var expand = content.path("expand").asText();
            if ("down".equals(expand))
                down.computeIfAbsent(new Track(regions.owner(id), r), k -> new TreeMap<>())
                        .put(c, id);
            if ("right".equals(expand) || "axisMember".equals(content.path("kind").asText()))
                across.computeIfAbsent(new Track(regions.owner(id), c), k -> new TreeMap<>())
                        .put(r, id);
        }
    }

    public String parent(JsonNode cell, String side) {
        var scope = cell.path("scope").path(side);
        if (!"auto".equals(scope.path("mode").asText())) return scope.path("cell").asText();
        var slot = slots.get(cell.path("id").asText());
        boolean left = side.equals("left");
        var track =
                (left ? down : across)
                        .get(
                                new Track(
                                        regions.owner(cell.path("id").asText()),
                                        left ? slot.row : slot.column));
        if (track == null) return "";
        var entry = track.lowerEntry(left ? slot.column : slot.row);
        return entry == null ? "" : entry.getValue();
    }

    public int row(String id) {
        return slots.get(id).row;
    }

    public int column(String id) {
        return slots.get(id).column;
    }

    public List<String> range(JsonNode ref, String pointer) {
        var first = ref.at("/start/cell").asText();
        var last = ref.at("/end/cell").asText();
        var key = List.of(first, last);
        var cached = ranges.get(key);
        if (cached != null) return cached;
        var a = slots.get(first);
        var b = slots.get(last);
        require(a != null && b != null, "RANGE_ENDPOINT", pointer);
        var out = new ArrayList<String>();
        for (var row :
                rows.subMap(Math.min(a.row, b.row), true, Math.max(a.row, b.row), true).values()) {
            var span =
                    row.subMap(
                            Math.min(a.column, b.column), true, Math.max(a.column, b.column), true);
            budget -= 1 + span.size();
            require(budget >= 0, "RANGE_LIMIT", pointer);
            out.addAll(span.values());
        }
        var result = List.copyOf(out);
        ranges.put(key, result);
        return result;
    }
}

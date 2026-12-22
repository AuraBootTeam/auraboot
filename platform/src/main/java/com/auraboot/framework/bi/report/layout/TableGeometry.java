package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

/** Union of all table edges and the ordinary block tracks, in micrometres. */
final class TableGeometry {
    static final int TRACKS = 48;
    record Heading(String label, int first, int end, int rows) {}
    private final List<Long> edges;
    final List<Double> widths = new ArrayList<>();
    private final Map<String, long[]> tables = new HashMap<>();
    private final long extent;

    TableGeometry(double space, List<JsonNode> blocks, boolean fit) {
        extent = Math.round(space * 1000);
        var cuts = new TreeSet<Long>();
        for (int i = 0; i <= TRACKS; i++) cuts.add(standard(i));
        for (var block : blocks) {
            if (!"table".equals(block.path("kind").asText())) continue;
            var cols = block.path("columns");
            int auto = 0;
            double fixed = 0;
            for (var col : cols)
                if (col.has("widthMm")) fixed += col.path("widthMm").asDouble();
                else auto++;
            if (auto == cols.size()) continue;
            double flexible = auto == 0 ? 0 : (space - fixed < auto ? space / cols.size() : (space - fixed) / auto);
            double total = fixed + auto * flexible;
            require(fit || total <= space + .0001, "BLOCK_WIDTH");
            double scale = Math.min(1, space / total);
            var stops = new long[cols.size() + 1];
            double x = 0;
            for (int i = 0; i < cols.size(); i++) {
                x += cols.get(i).path("widthMm").asDouble(flexible) * scale;
                stops[i+1] = Math.round(x * 1000);
                require(stops[i+1] - stops[i] >= 1000, "BLOCK_WIDTH");
                cuts.add(stops[i+1]);
            }
            tables.put(block.path("id").asText(), stops);
        }
        edges = List.copyOf(cuts);
        require(edges.size() <= 2049, "BLOCK_WIDTH");
        for (int i = 1; i < edges.size(); i++) widths.add((edges.get(i) - edges.get(i-1)) / 1000d);
    }

    private long standard(int i) {
        return Math.round((double) extent * i / TRACKS);
    }

    int edge(String table, int i, int n) {
        var stops = tables.get(table);
        long offset = stops == null ? standard(i * TRACKS / n) : stops[i];
        return Collections.binarySearch(edges, offset);
    }

    double width(int first, int end) {
        return (edges.get(end) - edges.get(first)) / 1000d;
    }

    // Merge only siblings. A leaf with no more ancestors fills the remaining levels.
    static List<List<Heading>> headings(JsonNode cols) {
        int depth = 1;
        for (var col : cols) depth = Math.max(depth, col.path("headings").size() + 1);
        var result = new ArrayList<List<Heading>>();
        for (int level = 0; level < depth; level++) {
            List<Heading> row = new ArrayList<>();
            for (int i = 0; i < cols.size();) {
                var col = cols.get(i);
                var path = col.path("headings");
                if (level == path.size())
                    row.add(new Heading(col.path("label").asText(), i, i + 1, depth - level));
                int end = i + 1;
                if (level < path.size()) {
                    while (end < cols.size() && siblings(path, cols.get(end).path("headings"), level)) end++;
                    row.add(new Heading(path.get(level).asText(), i, end, 1));
                }
                i = end;
            }
            result.add(row);
        }
        return result;
    }

    private static boolean siblings(JsonNode a, JsonNode b, int level) {
        if (b.size() <= level) return false;
        for (int i = 0; i <= level; i++) if (!a.get(i).equals(b.get(i))) return false;
        return true;
    }
}

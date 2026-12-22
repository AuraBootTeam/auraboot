package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.auraboot.framework.bi.report.compiler.GridRegions;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.auraboot.framework.bi.report.layout.GridTracks.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;

import java.util.*;

/** Lay out each island in its own key space, then align their template boundaries. */
final class RegionLayout {
    private record Part(
            GridTracks grid,
            int top,
            int left,
            int lanes,
            boolean across,
            int[] rowStarts,
            int[] colStarts) {}

    private static int[] starts(int size, java.util.function.IntUnaryOperator source, int tracks) {
        int[] offsets = new int[tracks + 1];
        for (int i = 0; i < size; i++) offsets[source.applyAsInt(i) + 1]++;
        for (int i = 1; i <= tracks; i++) offsets[i] += offsets[i - 1];
        return offsets;
    }

    static List<List<Positioned>> compose(
            GridTracks out, JsonNode layout, List<Cell> instances, boolean paged) {
        var regions = new GridRegions(layout);
        int h = layout.path("rows").size(), w = layout.path("columns").size();
        int[] heights = new int[h], widths = new int[w];
        var parts = new ArrayList<Part>();
        long budget = 4000000;
        for (int i = 0; i <= regions.frames.size(); i++) {
            var frame =
                    i == 0
                            ? new GridRegions.Frame(0, h - 1, 0, w - 1, 1, false, 0)
                            : regions.frames.get(i - 1);
            var local = JsonNodeFactory.instance.objectNode();
            for (int r = frame.top(); r <= frame.bottom(); r++)
                local.withArray("rows").add(layout.path("rows").get(r));
            for (int c = frame.left(); c <= frame.right(); c++)
                local.withArray("columns").add(layout.path("columns").get(c));
            if (i == 0 && layout.has("analytics")) local.set("analytics", layout.path("analytics"));
            for (var t : layout.path("cells"))
                if (regions.owner(t.path("id").asText()) == i) local.withArray("cells").add(t);
            for (var m : layout.path("merges"))
                if (regions.owner(m.path("anchor").asText()) == i) local.withArray("merges").add(m);
            int index = i;
            var grid =
                    new GridTracks(
                            local,
                            instances.stream()
                                    .filter(v -> regions.owner(v.id()) == index)
                                    .toList());
            budget -= (long) grid.rows.size() * grid.columns.size();
            require(budget >= 0, "LAYOUT_LIMIT");
            int[] rs =
                    starts(
                            grid.rows.size(),
                            k -> grid.rows.get(k).source(),
                            local.path("rows").size());
            int[] cs =
                    starts(
                            grid.columns.size(),
                            k -> grid.columns.get(k).source(),
                            local.path("columns").size());
            int records = 1;
            for (int r = 0; r < rs.length - 1; r++) records = Math.max(records, rs[r + 1] - rs[r]);
            for (int r = 0; r < rs.length - 1; r++) {
                int y = frame.top() + r;
                heights[y] =
                        Math.max(
                                heights[y],
                                Math.ceilDiv(
                                        frame.lanes() > 1 ? records : rs[r + 1] - rs[r],
                                        frame.lanes()));
            }
            for (int c = 0; c < cs.length - 1; c++) {
                int x = frame.left() + c;
                int extra = c == cs.length - 2 ? (frame.lanes() - 1) * grid.columns.size() : 0;
                widths[x] = Math.max(widths[x], cs[c + 1] - cs[c] + extra);
            }
            parts.add(
                    new Part(
                            grid,
                            frame.top(),
                            frame.left(),
                            frame.lanes(),
                            frame.across(),
                            rs,
                            cs));
        }
        var root = parts.getFirst();
        out.tracks.addAll(root.grid.tracks);
        int[] x = new int[w + 1], y = new int[h + 1];
        for (int i = 0; i < w; i++) {
            x[i + 1] = x[i] + widths[i];
            require(x[i + 1] <= 16384, "LAYOUT_LIMIT");
            for (int j = 0; j < widths[i]; j++)
                out.columns.add(
                        new Column(
                                i,
                                List.of(),
                                layout.path("columns").get(i).path("widthMm").asDouble()));
        }
        for (var part : parts) {
            if (part.lanes == 1) continue;
            int last = part.colStarts.length - 2;
            int base = x[part.left + last] + part.grid.columns.size() - part.colStarts[last];
            for (int j = 0; j < (part.lanes - 1) * part.grid.columns.size(); j++) {
                var replica = part.grid.columns.get(j % part.grid.columns.size());
                out.columns.set(
                        base + j,
                        new Column(part.left + replica.source(), List.of(), replica.width()));
            }
        }
        var result = new ArrayList<List<Positioned>>();
        int[] rootMap = new int[root.grid.rows.size() + 1];
        for (int k = 0; k < root.grid.rows.size(); k++) {
            var row = root.grid.rows.get(k);
            int r = row.source();
            int copies =
                    k + 1 == root.rowStarts[r + 1]
                            ? 1 + heights[r] - (root.rowStarts[r + 1] - root.rowStarts[r])
                            : 1;
            if (k == root.rowStarts[r]) y[r] = out.rows.size();
            for (int j = 0; j < copies; j++) {
                require(
                        out.rows.size() < 120000 && (long) (out.rows.size() + 1) * x[w] <= 2000000,
                        "LAYOUT_LIMIT");
                result.add(new ArrayList<>());
                out.rows.add(row);
            }
            rootMap[k + 1] = out.rows.size();
        }

        root.grid.groupEnds.forEach((key, end) -> out.groupEnds.put(key, rootMap[end]));
        for (var part : parts) {
            var g = part.grid;
            if (part.lanes > 1) {
                int depth = part.rowStarts.length - 1;
                int records = 1, base = 0;
                for (int r = 0; r < depth; r++)
                    if (part.rowStarts[r + 1] - part.rowStarts[r] > records) {
                        records = part.rowStarts[r + 1] - part.rowStarts[r];
                        base = part.rowStarts[r];
                    }
                int length = Math.ceilDiv(records, part.lanes);
                for (int c = 0; c < part.colStarts.length - 2; c++)
                    require(
                            widths[part.left + c] == part.colStarts[c + 1] - part.colStarts[c],
                            "LANE_COLUMNS");
                int start = y[part.top];
                out.blocks.add(
                        new RecordLanes(
                                start,
                                x[part.left],
                                g.columns.size(),
                                records,
                                part.lanes,
                                depth,
                                part.across));
                for (int r = 0; r < depth; r++) {
                    int first = part.rowStarts[r], size = part.rowStarts[r + 1] - first;
                    require(
                            size == records || size == 1 && g.rows.get(first).key().isEmpty(),
                            "LANE_KEYS");
                    if (depth > 1)
                        for (int group = 0; group < length; group++)
                            out.rows.set(
                                    start + group * depth + r,
                                    new Row(part.top + r, List.of(), List.of(), false));
                    for (int k = 0; k < records; k++) {
                        int index = first + (size == 1 ? 0 : k);
                        if (size > 1)
                            require(
                                    g.rows.get(index).key().equals(g.rows.get(base + k).key()),
                                    "LANE_KEYS");
                        var slot =
                                part.across || paged
                                        ? new RecordLanes.Slot(k % part.lanes, k / part.lanes)
                                        : RecordLanes.down(k, records, part.lanes);
                        int lane = slot.lane(), line = slot.line();
                        for (var box : g.resolve(index, true)) {
                            require(box.height() == 1, "LANE_MERGE");
                            result.get(start + line * depth + r)
                                    .add(
                                            new Positioned(
                                                    box.template(),
                                                    box.value(),
                                                    x[part.left]
                                                            + lane * g.columns.size()
                                                            + box.column(),
                                                    box.width(),
                                                    1));
                        }
                    }
                }
                continue;
            }

            for (int k = 0; k < g.rows.size(); k++) {
                int row =
                        part == root
                                ? rootMap[k]
                                : y[part.top + g.rows.get(k).source()]
                                        + k
                                        - part.rowStarts[g.rows.get(k).source()];
                for (var box : g.resolve(k)) {
                    int c = g.columns.get(box.column()).source();
                    int last = g.columns.get(box.column() + box.width() - 1).source();
                    int a = x[part.left + c] + box.column() - part.colStarts[c];
                    int b = last == c ? a + box.width() : x[part.left + last + 1];
                    int span = box.height();
                    if (span > 1) {
                        require(part.lanes == 1, "LANE_MERGE");
                        if (part == root) span = rootMap[k + span] - row;
                        else {
                            int end = k + span - 1, src = g.rows.get(end).source();
                            span = y[part.top + src] + end - part.rowStarts[src] + 1 - row;
                        }
                    }
                    if (part == root) {
                        int source = g.rows.get(k).source();
                        int repeat = layout.path("repeatHeaderRows").asInt();
                        boolean copied = false;
                        for (int z = 0; source < repeat && z < regions.frames.size(); z++) {
                            var f = regions.frames.get(z);
                            if (source < repeat - f.headers() || c < f.left() || c > f.right()) continue;
                            var lane = parts.get(z + 1);
                            int size = lane.grid.columns.size();
                            require(size == f.right() - f.left() + 1 && last <= f.right()
                                            && x[f.right() + 1] - x[f.left()] >= size * f.lanes(),
                                    "LANE_COLUMNS");
                            for (int n = 0; n < f.lanes(); n++) {
                                int column = x[f.left()] + n * size + c - f.left();
                                result.get(row).add(new Positioned(box.template(), box.value(),
                                        column, last - c + 1, span));
                            }
                            copied = true;
                            break;
                        }
                        if (copied) continue;
                    }
                    result.get(row)
                            .add(new Positioned(box.template(), box.value(), a, b - a, span));
                }
            }
        }
        for (var line : result) line.sort(Comparator.comparingInt(Positioned::column));
        return result;
    }
}

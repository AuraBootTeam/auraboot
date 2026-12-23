package com.auraboot.framework.bi.report.dataset;

import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.auraboot.framework.bi.report.compiler.GridIndex;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;

import java.util.*;

/** Per-calculation observation of projections, never an evaluator. Only ordinals leave the worker. */
public final class InstanceLineage {
    public record InstanceRead(String target, int row, int column, int container,
                               List<Integer> parents, List<Integer> reads, List<Integer> conditions,
                               List<String> positions, String childAddress, List<String> possibleCells, List<String> ranges, List<Integer> sourceRows, boolean truncated) {}
    public record InstanceSnapshot(List<InstanceRead> instances, boolean truncated) {}

    private record Key(int scope, String id, List<Object> dimensions) {}
    private static final class Entry {
        final Key key;
        final int row, column;
        final Set<Key> parents = new LinkedHashSet<>();
        final Set<Integer> reads = new LinkedHashSet<>(), conditions = new LinkedHashSet<>();
        final List<String> positions = new ArrayList<>();
        String childAddress;
        final List<String> ranges = new ArrayList<>();
        List<Integer> sourceRows = List.of();
        List<String> possibleCells = List.of();
        boolean truncated;
        Entry(Key key, int row, int column) {
            this.key = key;
            this.row = row;
            this.column = column;
        }
    }

    private final Map<Key, Integer> index = new HashMap<>();
    private final List<Entry> entries = new ArrayList<>();
    private final int limit;
    private int remaining = 32768;
    private int active = -1;
    private boolean predicate, truncated;

    public InstanceLineage() { this(4096); }
    InstanceLineage(int limit) { this.limit = limit; }

    int begin(int scope, String target, List<Object> key, int row, int column) {
        predicate = false;
        if (scope < -1 || entries.size() >= limit) {
            truncated = true;
            return active = -2;
        }
        var entry = new Entry(new Key(scope, target, key), row, column);
        active = entries.size();
        index.put(entry.key, active);
        entries.add(entry);
        return active;
    }

    static String address(GridIndex grid, String id) {
        String column = "";
        for (int x = grid.column(id) + 1; x > 0; x = (x - 1) / 26)
            column = (char) ('A' + (x - 1) % 26) + column;
        return column + (grid.row(id) + 1);
    }

    // Child IDs are local to a pinned child plan and may overlap another child's IDs.
    void childTemplate(GridIndex grid, ReportCompiler.Step step) {
        if (active < 0) return;
        var entry = entries.get(active);
        entry.childAddress = address(grid, entry.key.id);
        var possible = new ArrayList<String>();
        for (var ref : step.inputs()) {
            if (!ref.startsWith("cell/") && !ref.startsWith("window/") && !ref.startsWith("child/")) continue;
            if (possible.size() >= 128 || remaining == 0) {
                entry.truncated = truncated = true;
                break;
            }
            remaining--;
            possible.add(address(grid, ref.substring(ref.indexOf('/') + 1)));
        }
        entry.possibleCells = List.copyOf(possible);
    }

    void condition(int scope, String target, List<Object> key) {
        active = index.getOrDefault(new Key(scope, target, key), -2);
        predicate = true;
    }

    void parent(String target, List<Object> dimensions) {
        if (active < 0) return;
        var e = entries.get(active);
        e.parents.add(new Key(e.key.scope, target, dimensions));
    }

    void read(String target, List<Object> dimensions) {
        if (active < 0) return;
        var e = entries.get(active);
        var edge = index.get(new Key(e.key.scope, target, dimensions));
        var set = predicate ? e.conditions : e.reads;
        if (edge != null && set.contains(edge)) return;
        if (edge == null || remaining == 0 || set.size() >= 128) {
            e.truncated = truncated = true;
            return;
        }
        remaining--;
        set.add(edge);
    }

    void range(String description) {
        if (active < 0) return;
        var e = entries.get(active);
        if (remaining == 0 || e.ranges.size() >= 128) {
            e.truncated = truncated = true;
            return;
        }
        remaining--;
        e.ranges.add(description);
    }

    private final Map<Integer, Integer> tracks = new HashMap<>();

    // Track identities survive pagination. Never join by formatted or numeric value.
    public void group(String id, int track, int ordinal, String kind, int depth, List<Integer> rows) {
        int entry = begin(-1, id, List.of(track), ordinal, 1);
        if (entry < 0) return;
        tracks.put(track, entry);
        range(kind + "/" + depth);
        var e = entries.get(entry);
        int count = Math.min(remaining, Math.min(128, rows.size()));
        if (count < rows.size()) e.truncated = truncated = true;
        remaining -= count;
        e.sourceRows = List.copyOf(rows.subList(0, count));
    }

    public InstanceSnapshot freezeGroups(PaperLayout.Plan plan) {
        for (var page : plan.pages()) {
            int y = 0;
            for (var line : page.lines()) {
                var slot = tracks.get(line.track());
                if (slot != null) {
                    var e = entries.get(slot);
                    for (var box : line.boxes()) {
                        if (e.positions.size() >= 32) {
                            e.truncated = truncated = true;
                            break;
                        }
                        e.positions.add(page.number() + "/" + y + "/" + box.x());
                    }
                }
                y++;
            }
        }
        return snapshot();
    }

    private void locate(PaperLayout.Plan plan, int scope, String prefix) {
        for (var page : plan.pages()) {
            int y = 0;
            for (var line : page.lines()) {
                for (var box : line.boxes()) {
                    if (box.row() == null || box.column() == null) continue;
                    var dimensions = new ArrayList<>(box.row());
                    dimensions.addAll(box.column());
                    var i = index.get(new Key(scope, box.id(), dimensions));
                    if (i == null) continue;
                    var e = entries.get(i);
                    if (e.positions.size() >= 32) e.truncated = truncated = true;
                    else {
                        String position = prefix + page.number() + "/" + y + "/" + box.x();
                        e.positions.add(position);
                        if (box.child() != null) locate(box.child(), i, position + ":");
                    }
                }
                y++;
            }
        }
    }

    public InstanceSnapshot freeze(PaperLayout.Plan plan) {
        locate(plan, -1, "");
        return snapshot();
    }

    InstanceSnapshot snapshot() {
        var result = new ArrayList<InstanceRead>();
        for (var e : entries) {
            var parents = new ArrayList<Integer>();
            for (var parent : e.parents) {
                var i = index.get(parent);
                if (i == null) e.truncated = truncated = true;
                else parents.add(i);
            }
            result.add(new InstanceRead(e.key.id, e.row, e.column, e.key.scope,
                    List.copyOf(parents), List.copyOf(e.reads), List.copyOf(e.conditions),
                    List.copyOf(e.positions), e.childAddress, e.possibleCells, List.copyOf(e.ranges), e.sourceRows, e.truncated));
        }
        return new InstanceSnapshot(List.copyOf(result), truncated);
    }
}

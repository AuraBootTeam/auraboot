package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;

import java.time.LocalDate;
import java.util.*;

/** Resolve expanded track order from logical instance keys, never from their rendered labels. */
final class GridTracks {
    record Row(int source, List<Object> key, List<Integer> groups, boolean total) {}

    record Column(int source, List<Object> key, double width) {}

    record Positioned(JsonNode template, Cell value, int column, int width, int height) {}

    private record Key(String cell, List<Object> row, List<Object> column) {}

    private record Band(
            String id,
            String parent,
            int start,
            int end,
            String anchor,
            boolean placeholder,
            boolean keep) {}

    private record Shape(int y, int x) {}

    final List<RecordLanes> blocks = new ArrayList<>();
    final List<Row> rows = new ArrayList<>();
    final List<Column> columns = new ArrayList<>();
    final List<JsonNode> tracks = new ArrayList<>();
    final Map<Integer, Integer> groupEnds = new HashMap<>();
    private final Map<Integer, List<JsonNode>> content = new HashMap<>();
    private final Map<String, JsonNode> merges = new HashMap<>();
    private final Map<Key, Cell> values = new HashMap<>();
    private final Map<String, Shape> shapes = new HashMap<>();
    private final Map<String, LinkedHashSet<List<Object>>> members = new HashMap<>();
    private final Map<String, List<Band>> nesting = new HashMap<>();
    private final Map<String, Integer> x = new HashMap<>(), y = new HashMap<>();
    private final List<Integer> offsets = new ArrayList<>();
    private final Map<String, Map<List<Object>, List<List<Object>>>> byParent = new HashMap<>();
    private final List<List<List<Object>>> down = new ArrayList<>();
    private int group, work = 4_000_000;

    List<List<Positioned>> composite;

    GridTracks(JsonNode grid, List<Cell> instances) {
        this(grid, instances, false);
    }

    GridTracks(JsonNode grid, List<Cell> instances, boolean paged) {
        if (!grid.path("regions").isEmpty()) {
            composite = RegionLayout.compose(this, grid, instances, paged);
            return;
        }
        for (var row : grid.path("rows")) {
            y.put(row.path("id").asText(), tracks.size());
            tracks.add(row);
        }
        for (var col : grid.path("columns")) x.put(col.path("id").asText(), x.size());
        for (var c : grid.path("cells"))
            content.computeIfAbsent(y.get(c.path("row").asText()), k -> new ArrayList<>()).add(c);
        for (var m : grid.path("merges")) merges.put(m.path("anchor").asText(), m);
        for (var band : grid.at("/analytics/bands")) {
            var b =
                    new Band(
                            band.path("id").asText(),
                            band.path("parentBand").asText(),
                            y.get(band.path("firstRow").asText()),
                            y.get(band.path("lastRow").asText()),
                            band.path("anchor").asText(),
                            "placeholder".equals(band.path("empty").asText()),
                            band.path("keepTogether").asBoolean());
            nesting.computeIfAbsent(b.parent, k -> new ArrayList<>()).add(b);
        }
        for (var list : nesting.values()) list.sort(Comparator.comparingInt(Band::start));
        var columnDomains = new HashMap<String, LinkedHashSet<List<Object>>>();
        for (var value : instances) {
            require(
                    values.put(new Key(value.id(), value.row(), value.column()), value) == null,
                    "DUPLICATE_INSTANCE");
            shapes.put(value.id(), new Shape(value.row().size(), value.column().size()));
            members.computeIfAbsent(value.id(), k -> new LinkedHashSet<>()).add(value.row());
            columnDomains
                    .computeIfAbsent(value.id(), k -> new LinkedHashSet<>())
                    .add(value.column());
        }
        var maxColumns = new HashMap<Integer, Set<List<Object>>>();
        for (var c : grid.path("cells")) {
            String id = c.path("id").asText();
            int col = x.get(c.path("column").asText());
            var domain = columnDomains.get(id);
            if (domain == null) continue;
            var prior = maxColumns.get(col);
            if (prior == null || larger(domain, prior)) maxColumns.put(col, domain);
        }
        for (var col : grid.path("columns")) {
            int i = offsets.size();
            offsets.add(columns.size());
            for (var key : maxColumns.getOrDefault(i, Set.of(List.of())))
                columns.add(new Column(i, key, col.path("widthMm").asDouble()));
        }
        offsets.add(columns.size());
        for (int i = 0; i < tracks.size(); i++) {
            Set<List<Object>> keys = Set.of(List.of());
            for (var c : content.getOrDefault(i, List.of())) {
                var domain = members.get(c.path("id").asText());
                if (domain != null && larger(domain, keys)) keys = domain;
            }
            down.add(List.copyOf(keys));
        }
        expand("", 0, tracks.size() - 1, List.of(), List.of(), false);
        require(
                columns.size() <= 16384 && (long) rows.size() * columns.size() <= 2_000_000,
                "LAYOUT_LIMIT");
    }

    private static boolean larger(Set<List<Object>> a, Set<List<Object>> b) {
        int diff = a.iterator().next().size() - b.iterator().next().size();
        return diff > 0 || (diff == 0 && a.size() > b.size());
    }

    private void expand(
            String parent,
            int start,
            int end,
            List<Object> key,
            List<Integer> path,
            boolean keepTotal) {
        var children = nesting.getOrDefault(parent, List.of());
        int pos = 0;
        for (int i = start; i <= end; i++) {
            require(--work >= 0 && rows.size() < 120000, "LAYOUT_LIMIT");
            if (pos < children.size() && children.get(pos).start == i) {
                var band = children.get(pos++);
                var partitions =
                        byParent.computeIfAbsent(
                                band.id,
                                ignored -> {
                                    var map = new LinkedHashMap<List<Object>, List<List<Object>>>();
                                    for (var member :
                                            members.getOrDefault(
                                                    band.anchor, new LinkedHashSet<>())) {
                                        require(member.size() > key.size(), "BAND_PATH");
                                        map.computeIfAbsent(
                                                        member.subList(0, key.size()),
                                                        unused -> new ArrayList<>())
                                                .add(member);
                                    }
                                    return map;
                                });
                var list = partitions.getOrDefault(key, List.of());
                if (list.isEmpty() && band.placeholder) list = List.of(key);
                for (var member : list) {
                    int groupId = ++group;
                    var chain = new ArrayList<>(path);
                    if (band.keep) chain.add(groupId);
                    expand(
                            band.id,
                            band.start,
                            band.end,
                            member,
                            List.copyOf(chain),
                            band.start != band.end);
                    groupEnds.put(groupId, rows.size());
                }
                i = band.end;
            } else {
                var choices = down.get(i);
                if (choices.getFirst().size() <= key.size() || !parent.isEmpty()) {
                    // A plain expanding grid can also end with an unscoped grand total.
                    // Classify by measure and grain, independently of display text or style.
                    boolean grandTotal =
                            parent.isEmpty()
                                    && i == end
                                    && !rows.isEmpty()
                                    && !rows.getLast().key().isEmpty()
                                    && content.getOrDefault(i, List.of()).stream()
                                            .anyMatch(
                                                    c ->
                                                            "measure"
                                                                    .equals(
                                                                            c.at("/content/kind")
                                                                                    .asText()));
                    rows.add(new Row(i, key, path, (keepTotal && i == end) || grandTotal));
                } else for (var member : choices) rows.add(new Row(i, member, path, false));
            }
        }
    }

    private static List<Object> normalized(JsonNode template, List<Object> col) {
        String level = template.at("/content/level").asText();
        if (col.isEmpty() || !(col.getFirst() instanceof LocalDate date)) return col;
        return switch (level) {
            case "year" -> List.of(date.withDayOfYear(1));
            case "quarter" ->
                    List.of(
                            date.withMonth(1 + (date.getMonthValue() - 1) / 3 * 3)
                                    .withDayOfMonth(1));
            default -> col;
        };
    }

    List<Positioned> resolve(int n) {
        return resolve(n, false);
    }

    List<Positioned> resolve(int n, boolean split) {
        if (composite != null) return composite.get(n);
        var row = rows.get(n);
        var out = new ArrayList<Positioned>();
        for (var t : content.getOrDefault(row.source, List.of())) {
            String id = t.path("id").asText();
            var shape = shapes.get(id);
            if (shape == null || shape.y > row.key.size()) continue;
            var r = row.key.subList(0, shape.y);
            int source = x.get(t.path("column").asText());
            var merge = merges.get(id);
            int height = merge == null ? 1 : merge.path("rowSpan").asInt();
            int end = offsets.get(source + (merge == null ? 1 : merge.path("columnSpan").asInt()));
            require(
                    n + height <= rows.size()
                            && rows.get(n + height - 1).source == row.source + height - 1,
                    "MERGE_CONFLICT");
            if (!split
                    && shape.y < row.key.size()
                    && "dimension".equals(t.at("/content/kind").asText())) {
                if (n > 0
                        && rows.get(n - 1).source == row.source
                        && rows.get(n - 1).key.size() >= shape.y
                        && rows.get(n - 1).key.subList(0, shape.y).equals(r)) continue;
                while (n + height < rows.size()
                        && rows.get(n + height).source == row.source
                        && rows.get(n + height).key.size() >= shape.y
                        && rows.get(n + height).key.subList(0, shape.y).equals(r)) height++;
            }
            for (int j = offsets.get(source); j < end; ) {
                var col = columns.get(j).key;
                require(shape.x <= col.size(), "COLUMN_PATH");
                var k = normalized(t, col.subList(0, shape.x));
                int next = j + 1;
                while (next < end
                        && columns.get(next).key.size() >= shape.x
                        && normalized(t, columns.get(next).key.subList(0, shape.x)).equals(k))
                    next++;
                var value = values.get(new Key(id, r, k));
                if (value != null) out.add(new Positioned(t, value, j, next - j, height));
                j = next;
            }
        }
        out.sort(Comparator.comparingInt(Positioned::column));
        return out;
    }
}

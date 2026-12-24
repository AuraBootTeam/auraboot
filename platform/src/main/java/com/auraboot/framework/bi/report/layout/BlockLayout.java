package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.*;

import com.auraboot.framework.bi.report.dataset.BlockFacts;
import com.auraboot.framework.bi.report.dataset.InstanceLineage;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;

public final class BlockLayout {
    private static final int TRACKS = TableGeometry.TRACKS;
    private final TableGeometry geometry;
    private final List<Line> tiers = new ArrayList<>();

    private record Item(String label, Object value, JsonNode spec, boolean metric) {}

    private record Frame(Line line, boolean detail) {}

    private final JsonNode doc;
    private final BlockFacts facts;
    private final PrintMetrics metrics;
    private final Map<String, JsonNode> measures = new LinkedHashMap<>();
    private final Map<String, JsonNode> fields = new HashMap<>();
    private final List<List<Line>> pages = new ArrayList<>();
    private final List<Frame> frames = new ArrayList<>();
    private final double width, height, left, right, top, bottom, header, footer, body, space;
    private final int limit;
    private final BlockGraphics graphics = new BlockGraphics();
    private List<Line> page = new ArrayList<>();
    private String dataset, id, overlay;
    private boolean repeatMark;
    private Line heading;
    private final String subtotal;
    private final Map<Integer, BigDecimal> contributions = new HashMap<>();
    private double used;
    private int detail, index, slots;

    public static Plan render(JsonNode doc, BlockFacts facts, String digest) {
        return render(doc, facts, digest, null);
    }

    public static Plan render(JsonNode doc, BlockFacts facts, String digest, Options options) {
        return render(doc, facts, digest, options, null);
    }

    private InstanceLineage lineage;
    private int groupOrdinal;
    private final Map<List<Object>, List<Integer>> members = new HashMap<>();

    public static Plan render(JsonNode doc, BlockFacts facts, String digest, Options options,
                              InstanceLineage lineage) {
        var layout = new BlockLayout(doc, facts, options);
        layout.lineage = lineage;
        return layout.plan(digest).withOutput(doc);
    }

    private BlockLayout(JsonNode doc, BlockFacts facts, Options options) {
        subtotal = OutputPolicy.source(doc, options);
        this.doc = doc;
        this.facts = facts;
        metrics = new PrintMetrics(doc);
        for (var m : doc.path("measures")) measures.put(m.path("id").asText(), m);
        var p = doc.path("page");
        double[] dims = PaperLayout.dimensions(p.path("paper"));
        boolean wide = "landscape".equals(p.path("orientation").asText());
        width = wide ? Math.max(dims[0], dims[1]) : Math.min(dims[0], dims[1]);
        height = wide ? Math.min(dims[0], dims[1]) : Math.max(dims[0], dims[1]);
        var margins = p.path("marginMm");
        top = margins.path("top").asDouble();
        bottom = margins.path("bottom").asDouble();
        left = margins.path("left").asDouble();
        right = margins.path("right").asDouble();
        header = doc.at("/bands/header/heightMm").asDouble();
        footer = doc.at("/bands/footer/heightMm").asDouble();
        space = width - left - right;
        body = height - top - bottom - header - footer - (subtotal == null ? 0 : 12);
        limit = p.path("maxDataRows").asInt();
        require(space > 10 && body > 10, "NO_BODY_SPACE");
        geometry = new TableGeometry(space, facts.blocks(), "width".equals(p.path("fit").asText()));
    }

    private Plan plan(String digest) {
        for (var b : facts.blocks()) {
            id = b.path("id").asText();
            dataset = b.path("dataset").asText();
            fields.clear();
            for (var ds : doc.path("datasets"))
                if (dataset.equals(ds.path("id").asText()))
                    for (var f : ds.path("fields")) fields.put(f.path("id").asText(), f);
            heading = null;
            tiers.clear();
            if (b.path("breakBefore").asBoolean()) flush();
            if (b.has("title"))
                line(List.of(text(b.path("title").asText(), b)), true, false, false);
            switch (b.path("kind").asText()) {
                case "pageBreak" -> flush();
                case "richText" -> {
                    for (var run : b.path("runs"))
                        line(List.of(text(run.path("text").asText(), run)), false, false, false);
                }
                case "cards" -> cards(b);
                case "table" -> table(b);
                case "groupedTable" -> grouped(b);
                case "crossTab" -> pivot(b);
                case "chart" -> {
                    String category = b.path("category").asText();
                    var data = facts.groups(dataset, List.of(category));
                    if (data.isEmpty()) empty();
                    else {
                        var labels = data.keySet().stream().map(k -> label(k.getFirst())).toList();
                        double h = b.path("heightMm").asDouble();
                        var series = new ArrayList<PlotSeries>();
                        for (var s : b.path("series")) {
                            var key = s.path("measure").asText();
                            series.add(
                                    new PlotSeries(
                                            BlockGraphics.title(s, measures),
                                            s.path("mark").asText(),
                                            s.path("color").asText(),
                                            s.path("axis").asText(),
                                            data.values().stream()
                                                    .map(
                                                            v ->
                                                                    v.get(key) == null
                                                                            ? null
                                                                            : v.get(key)
                                                                                    .toPlainString())
                                                    .toList()));
                        }
                        var plot = BlockGraphics.plot(b, labels, series);
                        image(
                                h,
                                graphics.chart(plot, labels, space, h),
                                labels,
                                plot);
                    }
                }
                case "barcode" -> {
                    String value = facts.argument(b.path("value"));
                    double h = b.path("heightMm").asDouble();
                    image(h, graphics.barcode(b, value, space, h));
                    if (b.path("showText").asBoolean())
                        line(List.of(text(value, b)), false, false, false);
                }
                case "watermark" -> {
                    require(overlay == null, "ONE_WATERMARK");
                    overlay = graphics.watermark(b, space, body);
                    repeatMark = b.path("repeat").asBoolean();
                }
                default -> throw new IllegalArgumentException("BLOCK_KIND");
            }
            place(b);
        }
        flush();
        require(!pages.isEmpty(), "EMPTY_REPORT");
        String date = LocalDate.now(ZoneId.of(doc.at("/policy/timeZone").asText())).toString();
        List<Page> output = new ArrayList<>();
        int count = pages.size();
        BigDecimal running = BigDecimal.ZERO;
        for (int i = 1; i <= count; i++) {
            var brought = running;
            var amount = BigDecimal.ZERO;
            for (var line : pages.get(i - 1))
                amount = amount.add(contributions.getOrDefault(line.index(), BigDecimal.ZERO));
            running = running.add(amount);
            output.add(
                    new Page(
                            i,
                            i,
                            1,
                            geometry.widths,
                            pages.get(i - 1),
                            PaperLayout.labels(doc, date, "header", i, count),
                            PaperLayout.labels(doc, date, "footer", i, count),
                            subtotal == null ? null : brought.toPlainString(),
                            subtotal == null ? null : amount.toPlainString(),
                            subtotal == null ? null : running.toPlainString(),
                            "flow",
                            i == 1 || repeatMark ? overlay : null));
        }
        return new Plan(
                width, height, left, right, top, bottom, header, footer, 1, 0, digest, output, null,
                null);
    }

    private void image(double h, String png) {
        image(h, png, null, null);
    }

    private void image(double h, String png, List<String> labels, Plot plot) {
        require(h > 0 && h <= body, "BLOCK_HEIGHT");
        frames.add(
                new Frame(
                        new Line(
                                index,
                                index++,
                                h,
                                List.of(),
                                png,
                                labels == null ? null : id,
                                labels,
                                plot),
                        false));
    }

    private void flush() {
        if (page.isEmpty()) return;
        require(pages.size() < 500, "PAGE_LIMIT");
        pages.add(page);
        page = new ArrayList<>();
        used = 0;
        detail = 0;
    }

    private void put(Line line) {
        require(used + line.height() <= body + .0001, "BLOCK_HEIGHT");
        page.add(line);
        used += line.height();
    }

    private void place(JsonNode b) {
        double total = frames.stream().mapToDouble(f -> f.line.height()).sum();
        if (b.path("keepTogether").asBoolean() && total <= body && used + total > body) flush();
        int first = heading == null ? -1 : frames.indexOf(new Frame(tiers.getFirst(), false));
        int after = first + tiers.size();
        double headerSize = tiers.stream().mapToDouble(Line::height).sum();
        if (first >= 0) {
            double lead = headerSize;
            if (after < frames.size()) lead += frames.get(after).line.height();
            if (first > 0) lead += frames.getFirst().line.height();
            if (used + lead > body || (limit > 0 && detail >= limit)) flush();
            require(lead <= body + .0001, "BLOCK_HEIGHT");
        }
        for (int i = 0; i < frames.size(); i++) {
            var frame = frames.get(i);
            var line = frame.line();
            double need = line.height();
            boolean keep = i + 1 < frames.size() && frame.detail
                    && !frames.get(i + 1).detail && doc.at("/page/keepTotal").asBoolean();
            if (keep) need += frames.get(i + 1).line.height();
            if (first < 0 && i == 0 && frames.size() > 1)
                need += frames.get(1).line.height();
            boolean repeat = first >= 0 && i >= after && b.path("repeatHeader").asBoolean();
            // Never leave a heading on its own just to keep an oversized total.
            if (first >= 0 && i == after && used + need > body) need = line.height();
            if (used + Math.min(body, need) > body + .0001
                    || (frame.detail && limit > 0 && detail >= limit)) {
                flush();
                if (repeat) tiers.forEach(this::put);
            }
            put(line);
            if (frame.detail) detail++;
        }
        frames.clear();
    }

    private static String label(Object v) {
        return Objects.toString(v, "—");
    }

    private Item text(String s, JsonNode spec) {
        return new Item(s, s, spec, false);
    }

    private Item metric(String m, Map<String, BigDecimal> values) {
        var def = measures.get(m);
        require(def != null && dataset.equals(def.path("dataset").asText()), "MEASURE_DATASET");
        return new Item(def.path("label").asText(), values.get(m), def, true);
    }

    private void line(List<Item> items, boolean head, boolean total, boolean data) {
        line(items, head, total, data, null, 0);
    }

    private void line(List<Item> items, boolean head, boolean total, boolean data,
                      List<TableGeometry.Heading> groups, int columns) {
        require(!items.isEmpty() && items.size() <= TRACKS, "BLOCK_WIDTH");
        slots += items.size();
        require(slots <= 100000 && index < 20000, "BLOCK_BUDGET");
        double h = 8;
        List<Box> boxes = new ArrayList<>();
        for (int i = 0; i < items.size(); i++) {
            var item = items.get(i);
            var group = groups == null ? null : groups.get(i);
            int n = columns == 0 ? items.size() : columns;
            String table = columns == 0 ? "" : id;
            int x = geometry.edge(table, group == null ? i : group.first(), n);
            int end = geometry.edge(table, group == null ? i + 1 : group.end(), n);
            int span = end - x, rows = group == null ? 1 : group.rows();
            var t = JsonNodeFactory.instance.objectNode();
            if (item.spec != null)
                for (String k : List.of("style", "format", "rules"))
                    if (item.spec.has(k)) t.set(k, item.spec.get(k));
            Object value = head ? item.label : item.value;
            String raw = value == null ? null : value.toString();
            String kind = value instanceof Number ? (item.metric ? "measure" : "number") : "text";
            t.putObject("content").put("kind", kind);
            var c = new Cell(id, List.of(), List.of(), raw);
            var ink =
                    metrics.ink(
                            new GridTracks.Positioned(t, c, x, span, rows),
                            geometry.width(x, end),
                            1,
                            head,
                            total);
            boxes.add(new Box(id, List.of(), List.of(), x, span, rows, raw, ink));
            h = Math.max(h, ink.height());
        }
        require(h < 144, "ROW_HEIGHT");
        frames.add(
                new Frame(
                        new Line(
                                index,
                                index++,
                                h,
                                boxes,
                                null,
                                data || (!head && !total) ? id : null,
                                null),
                        data));
    }

    private void header(List<Item> values) {
        line(values, true, false, false);
        heading = frames.getLast().line;
        tiers.add(heading);
    }

    private void empty() {
        line(List.of(text("暂无数据", null)), false, false, false);
    }

    private List<String> ids(JsonNode arr) {
        List<String> out = new ArrayList<>();
        arr.forEach(n -> out.add(n.asText()));
        return out;
    }

    private Map<String, BigDecimal> all() {
        return facts.groups(dataset, List.of()).get(List.of());
    }

    private void cards(JsonNode b) {
        var totals = all();
        var names = ids(b.path("measures"));
        int n = b.path("columns").asInt();
        require(n > 0, "CARD_COLUMNS");
        for (int i = 0; i < names.size(); i += n) {
            var values =
                    names.subList(i, Math.min(i + n, names.size())).stream()
                            .map(m -> metric(m, totals))
                            .toList();
            line(values, true, false, false);
            line(values, false, true, false);
        }
    }

    private String field(String name) {
        require(fields.containsKey(name), "BLOCK_FIELD");
        return fields.get(name).path("label").asText();
    }

    private void table(JsonNode b) {
        var columns = b.path("columns");
        for (var col : columns) field(col.path("field").asText());
        for (var level : TableGeometry.headings(columns)) {
            var labels = level.stream().map(h -> text(h.label(), null)).toList();
            line(labels, true, false, false, level, columns.size());
            heading = frames.getLast().line;
            tiers.add(heading);
        }
        var rows = facts.rows(dataset);
        if (rows.isEmpty()) empty();
        for (var row : rows) {
            var cells = new ArrayList<Item>();
            for (var col : columns) {
                String f = col.path("field").asText();
                if ((id + ":" + f).equals(subtotal) && row.get(f) != null)
                    contributions.put(index, new BigDecimal(row.get(f).toString()));
                cells.add(new Item(f, row.get(f), col, false));
            }
            line(cells, false, false, true, null, columns.size());
        }
        if (b.path("grandTotal").asBoolean() && !b.path("totals").isEmpty()) {
            var totals = all();
            List<Item> cells = new ArrayList<>();
            for (String m : ids(b.path("totals"))) cells.add(metric(m, totals));
            cells.addFirst(text("合计", null));
            line(cells, true, false, false);
            line(cells, false, true, false);
        }
    }

    private void grouped(JsonNode b) {
        var keys = new ArrayList<String>();
        var labels = new ArrayList<Item>();
        for (var g : b.path("groups")) {
            keys.add(g.path("field").asText());
            labels.add(text(field(keys.getLast()), null));
        }
        var names = ids(b.path("measures"));
        for (String m : names) labels.add(metric(m, Map.of()));
        header(labels);
        var levels = new ArrayList<Map<List<Object>, Map<String, BigDecimal>>>();
        for (int n = 0; n <= keys.size(); n++)
            levels.add(facts.groups(dataset, keys.subList(0, n)));
        if (lineage != null) {
            members.clear();
            groupOrdinal = 0;
            int ordinal = 0;
            for (var source : facts.rows(dataset)) {
                ordinal++;
                var tuple = keys.stream().map(source::get).toList();
                for (int n = 0; n <= keys.size(); n++) {
                    var list = members.computeIfAbsent(tuple.subList(0, n), ignored -> new ArrayList<>());
                    if (list.size() <= 128) list.add(ordinal);
                }
            }
        }
        var leaves = new ArrayList<>(levels.getLast().keySet());
        if (!facts.ordered()) leaves.sort(
                (a, c) -> {
                    for (int i = 0; i < a.size(); i++) {
                        int v = label(a.get(i)).compareTo(label(c.get(i)));
                        if (v != 0) return v;
                    }
                    return 0;
                });
        if (leaves.isEmpty()) empty();
        for (int i = 0; i < leaves.size(); i++) {
            var key = leaves.get(i);
            groupLine(keys.size(), names, key, levels.getLast().get(key), null);
            for (int n = keys.size(); n >= 1; n--) {
                var prefix = key.subList(0, n);
                var g = b.path("groups").get(n - 1);
                if (i + 1 < leaves.size() && prefix.equals(leaves.get(i + 1).subList(0, n)))
                    continue;
                if (g.path("subtotal").asBoolean())
                    groupLine(keys.size(), names, prefix, levels.get(n).get(prefix), "小计");
                if (g.path("breakAfter").asBoolean() && i + 1 < leaves.size()) {
                    var keep = heading;
                    place(b);
                    flush();
                    frames.add(new Frame(keep, false));
                }
            }
        }
        if (b.path("grandTotal").asBoolean())
            groupLine(keys.size(), names, List.of(), levels.getFirst().get(List.of()), "合计");
    }

    private void groupLine(
            int size,
            List<String> names,
            List<Object> key,
            Map<String, BigDecimal> data,
            String note) {
        var cells = new ArrayList<Item>();
        for (var v : key) cells.add(text(label(v), null));
        while (cells.size() < size) cells.add(text("", null));
        if (note != null)
            cells.set(
                    size - 1,
                    text((key.size() == size ? label(key.getLast()) + " " : "") + note, null));
        for (String m : names) cells.add(metric(m, data));
        if (lineage != null)
            lineage.group(id, index, ++groupOrdinal, note == null ? "group" : key.isEmpty() ? "total" : "subtotal",
                    key.size(), members.getOrDefault(key, List.of()));
        line(cells, false, note != null, note == null);
    }

    private void pivot(JsonNode b) {
        var rows = ids(b.path("rows"));
        var cols = ids(b.path("columns"));
        var ms = ids(b.path("measures"));
        var both = new ArrayList<>(rows);
        both.addAll(cols);
        var rowMap = facts.groups(dataset, rows);
        var colMap = facts.groups(dataset, cols);
        var values = facts.groups(dataset, both);
        boolean rt = b.path("rowTotals").asBoolean();
        require(rows.size() + (colMap.size() + (rt ? 1 : 0)) * ms.size() <= TRACKS, "PIVOT_WIDTH");
        var labels = new ArrayList<Item>();
        for (String f : rows) labels.add(text(field(f), null));
        for (var key : colMap.keySet())
            for (String m : ms)
                labels.add(
                        text(
                                String.join(" / ", key.stream().map(BlockLayout::label).toList())
                                        + "\n"
                                        + metric(m, Map.of()).label,
                                null));
        if (rt) for (String m : ms) labels.add(text("合计 " + metric(m, Map.of()).label, null));
        header(labels);
        if (rowMap.isEmpty()) empty();
        for (var row : rowMap.keySet()) {
            var cells = new ArrayList<Item>();
            for (Object v : row) cells.add(text(label(v), null));
            for (var col : colMap.keySet()) {
                var coordinate = new ArrayList<>(row);
                coordinate.addAll(col);
                for (String m : ms) cells.add(metric(m, values.getOrDefault(coordinate, Map.of())));
            }
            if (rt) for (String m : ms) cells.add(metric(m, rowMap.get(row)));
            line(cells, false, false, true);
        }
        if (b.path("columnTotals").asBoolean() || b.path("grandTotal").asBoolean()) {
            var cells = new ArrayList<Item>();
            for (String f : rows) cells.add(text(cells.isEmpty() ? "合计" : "", null));
            for (var col : colMap.values())
                for (String m : ms)
                    cells.add(metric(m, b.path("columnTotals").asBoolean() ? col : Map.of()));
            if (rt)
                for (String m : ms)
                    cells.add(metric(m, b.path("grandTotal").asBoolean() ? all() : Map.of()));
            line(cells, false, true, false);
        }
    }
}

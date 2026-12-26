package com.auraboot.framework.bi.report.layout;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;

/** Millimetre-based paper plan. All coordinates are zero-based except page numbers. */
public final class PaperLayout {
    public record Box(
            String id,
            List<Object> row,
            List<Object> column,
            int x,
            int colspan,
            int rowspan,
            String raw,
            PrintMetrics.Ink ink,
            Plan child,
            GridArtwork.Figure figure) {
        public Box(
                String id,
                List<Object> row,
                List<Object> column,
                int x,
                int colspan,
                int rowspan,
                String raw,
                PrintMetrics.Ink ink) {
            this(id, row, column, x, colspan, rowspan, raw, ink, null, null);
        }
    }

    public record PlotSeries(
            String label, String mark, String color, String axis, List<String> values) {}

    public record Sector(String label, String color, String share) {}

    public record Scale(double min, double max, List<String> ticks) {}

    public record Plot(
            String shape,
            List<PlotSeries> series,
            boolean legend,
            List<Sector> slices,
            String total,
            Map<String, Scale> scales) {}

    public record Line(
            int index,
            int track,
            double height,
            List<Box> boxes,
            String png,
            String component,
            List<String> categories,
            Plot plot) {
        public Line(
                int index,
                int track,
                double height,
                List<Box> boxes,
                String png,
                String component,
                List<String> categories) {
            this(index, track, height, boxes, png, component, categories, null);
        }

        public Line(int index, int track, double height, List<Box> boxes, String png) {
            this(index, track, height, boxes, png, null, null);
        }

        public Line(int index, int track, double height, List<Box> boxes) {
            this(index, track, height, boxes, null);
        }
    }

    public record Label(String text, String align) {}

    @Schema(name = "PaperLayoutPage")
    public record Page(
            int number,
            int segment,
            int slice,
            List<Double> widths,
            List<Line> lines,
            List<Label> header,
            List<Label> footer,
            String brought,
            String subtotal,
            String cumulative,
            String reason,
            String overlay,
            BookLayout.Frame frame) {
        public Page(
                int number,
                int segment,
                int slice,
                List<Double> widths,
                List<Line> lines,
                List<Label> header,
                List<Label> footer,
                String brought,
                String subtotal,
                String cumulative,
                String reason,
                String overlay) {
            this(
                    number,
                    segment,
                    slice,
                    widths,
                    lines,
                    header,
                    footer,
                    brought,
                    subtotal,
                    cumulative,
                    reason,
                    overlay,
                    null);
        }
    }

    @Schema(name = "PaperLayoutPlan")
    public record Plan(
            double width,
            double height,
            double left,
            double right,
            double top,
            double bottom,
            double headerHeight,
            double footerHeight,
            double scale,
            int repeat,
            String digest,
            List<Page> pages,
            Imprint imprint,
            @com.fasterxml.jackson.annotation.JsonInclude(
                            com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                    ChartPreview.Stats chartPreview,
            List<OutputPolicy.Chart> outputCharts, boolean noData) {
        public Plan(double width, double height, double left, double right, double top,
                double bottom, double headerHeight, double footerHeight, double scale,
                int repeat, String digest, List<Page> pages, Imprint imprint,
                ChartPreview.Stats chartPreview, List<OutputPolicy.Chart> outputCharts) {
            this(width, height, left, right, top, bottom, headerHeight, footerHeight, scale,
                    repeat, digest, pages, imprint, chartPreview, outputCharts, false);
        }
        public Plan(double width, double height, double left, double right, double top,
                double bottom, double headerHeight, double footerHeight, double scale,
                int repeat, String digest, List<Page> pages, Imprint imprint,
                ChartPreview.Stats chartPreview) {
            this(width, height, left, right, top, bottom, headerHeight, footerHeight, scale,
                    repeat, digest, pages, imprint, chartPreview, List.of());
        }

        Plan withOutput(JsonNode doc) {
            return new Plan(width, height, left, right, top, bottom, headerHeight, footerHeight,
                    scale, repeat, digest, pages, imprint, chartPreview, OutputPolicy.charts(doc, this));
        }

        Plan withStats(ChartPreview.Stats stats) {
            return new Plan(
                    width,
                    height,
                    left,
                    right,
                    top,
                    bottom,
                    headerHeight,
                    footerHeight,
                    scale,
                    repeat,
                    digest,
                    pages,
                    imprint,
                    stats, outputCharts);
        }
    }

    @Schema(name = "PaperLayoutOptions")
    public record Options(int version, double sliceMm, int repeatColumns, String contribution) {}

    private record Segment(int first, int end, String reason) {}

    private record Slice(int first, int end, int repeated) {}

    private final GridTracks tracks;
    private final JsonNode doc, page;
    private final Options options;
    private final int repeat, limit;
    private final double width,
            height,
            left,
            right,
            top,
            bottom,
            header,
            footer,
            body,
            available,
            scale;
    private final double[] offsets;
    private double[] heights;
    private boolean[] locked, forced;
    private final List<Line> lines = new ArrayList<>();
    private final List<Slice> slices = new ArrayList<>();
    private final String date;

    static void require(boolean ok, String reason) {
        if (!ok) throw new BusinessException(ResponseCode.BadParam, reason);
    }

    public static Plan render(JsonNode doc, List<Cell> instances, String digest, Options options) {
        return render(doc, instances, digest, options, null);
    }

    public static Plan render(
            JsonNode doc,
            List<Cell> instances,
            String digest,
            Options options,
            ChartPreview preview) {
        if (!doc.at("/layout/materialized").asBoolean()
                && instances.stream().anyMatch(v -> v.id().contains("#"))) {
            doc = com.auraboot.framework.bi.report.dataset.SpillGrid.materialize(doc, instances);
            if (!doc.path("layout").has("sheet"))
                ((com.fasterxml.jackson.databind.node.ObjectNode) doc.path("layout"))
                        .putObject("sheet")
                        .put("name", "Sheet1")
                        .put("position", 0);
            for (var sheet : com.auraboot.framework.bi.report.compiler.WorkbookGrid.ordered(doc))
                ((com.fasterxml.jackson.databind.node.ObjectNode) sheet.path("layout"))
                        .put("materialized", true);
        }
        if (!doc.at("/layout").has("sheet")
                && !doc.at("/layout/materialized").asBoolean()
                && (doc.at("/layout").findValuesAsText("kind").contains("array")
                        || !doc.at("/layout").findValues("spill").isEmpty())) {
            doc = doc.deepCopy();
            var layout = (com.fasterxml.jackson.databind.node.ObjectNode) doc.path("layout");
            layout.put("materialized", true)
                    .putObject("sheet")
                    .put("name", "Sheet1")
                    .put("position", 0);
        }
        var setting = options == null ? new Options(1, 0, 0, null) : options;
        require(
                setting.version == 1
                        && setting.repeatColumns >= 0
                        && setting.sliceMm >= 0
                        && Double.isFinite(setting.sliceMm),
                "PAGE_POLICY");
        var art = new GridArtwork(doc, instances, preview);
        var result =
                doc.at("/layout").has("sheet")
                        ? BookLayout.render(doc, instances, digest, setting, art)
                        : sheet(doc, instances, setting, digest, art);
        return (preview == null ? result : result.withStats(preview.finish())).withOutput(doc);
    }

    static Plan sheet(
            JsonNode doc, List<Cell> instances, Options setting, String digest, GridArtwork art) {
        var source = OutputPolicy.source(doc, setting);
        return new PaperLayout(doc, instances,
                new Options(setting.version(), setting.sliceMm(), setting.repeatColumns(), source),
                art).plan(digest, instances);
    }

    static double[] dimensions(JsonNode paper) {
        return switch (paper.path("size").asText()) {
            case "A3" -> new double[] {297, 420};
            case "A4" -> new double[] {210, 297};
            case "A5" -> new double[] {148, 210};
            case "letter" -> new double[] {215.9, 279.4};
            case "legal" -> new double[] {215.9, 355.6};
            default ->
                    new double[] {
                        paper.path("widthMm").asDouble(), paper.path("heightMm").asDouble()
                    };
        };
    }

    private PaperLayout(JsonNode doc, List<Cell> instances, Options settings, GridArtwork art) {
        this.doc = doc;
        options = settings;
        page = doc.path("page");
        var grid = doc.path("layout");
        date = LocalDate.now(ZoneId.of(doc.at("/policy/timeZone").asText())).toString();
        tracks = new GridTracks(grid, instances, true);
        repeat = ConditionalFormat.compact(tracks, grid, grid.path("repeatHeaderRows").asInt());
        limit = page.path("maxDataRows").asInt(0);
        require(repeat <= tracks.rows.size(), "REPEAT_HEADER");
        var paper = page.path("paper");
        double[] size = dimensions(paper);
        boolean landscape = "landscape".equals(page.path("orientation").asText());
        width = landscape ? Math.max(size[0], size[1]) : Math.min(size[0], size[1]);
        height = landscape ? Math.min(size[0], size[1]) : Math.max(size[0], size[1]);
        var margins = page.path("marginMm");
        top = margins.path("top").asDouble();
        left = margins.path("left").asDouble();
        bottom = margins.path("bottom").asDouble();
        header = doc.at("/bands/header/heightMm").asDouble();
        footer = doc.at("/bands/footer/heightMm").asDouble();
        right = margins.path("right").asDouble();
        double printable = width - left - right;
        available = options.sliceMm > 0 ? Math.min(printable, options.sliceMm) : printable;
        require(available > 0, "NO_BODY_SPACE");
        double natural = tracks.columns.stream().mapToDouble(GridTracks.Column::width).sum();
        scale =
                options.sliceMm == 0 && "width".equals(page.path("fit").asText())
                        ? Math.min(1, available / natural)
                        : 1;
        offsets = new double[tracks.columns.size() + 1];
        for (int i = 1; i < offsets.length; i++)
            offsets[i] = offsets[i - 1] + tracks.columns.get(i - 1).width() * scale;
        heights = new double[tracks.rows.size() + 1];
        locked = new boolean[heights.length];
        forced = new boolean[heights.length];
        measure(instances, art);
        if (instances.stream().anyMatch(c -> c.child() != null && c.child().pages.size() > 1))
            expandChildren();
        body =
                height
                        - top
                        - bottom
                        - header
                        - footer
                        - heights[repeat]
                        - (options.contribution == null ? 0 : 12);
        require(body > 0, "NO_BODY_SPACE");
        require(!locked[repeat], "REPEAT_MERGE");
        for (int i = 1; i < heights.length; i++)
            require(!forced[i] || !locked[i], "BREAK_CONFLICT");
    }

    static boolean shouldBreak(JsonNode rule, String raw) {
        if (raw == null || raw.isBlank()) return false;
        try {
            int cmp = new BigDecimal(raw).compareTo(rule.path("threshold").decimalValue());
            return switch (rule.path("op").asText()) {
                case "gt" -> cmp > 0;
                case "gte" -> cmp >= 0;
                case "lt" -> cmp < 0;
                case "lte" -> cmp <= 0;
                case "eq" -> cmp == 0;
                case "ne" -> cmp != 0;
                default -> false;
            };
        } catch (NumberFormatException e) {
            return false;
        }
    }

    private void measure(List<Cell> instances, GridArtwork art) {
        var metrics = new PrintMetrics(doc, instances);
        int[] cover = new int[offsets.length];
        boolean[] unsafe = new boolean[offsets.length];
        boolean found = false;
        var pending = new double[heights.length];
        for (int i = 0; i < tracks.rows.size(); i++) {
            var row = tracks.rows.get(i);
            var track = tracks.tracks.get(row.source());
            if (page.path("keepTotal").asBoolean() && row.total() && i > repeat) locked[i] = true;
            // A repeated detail binds only its final instance to the next visible template row.
            if (i >= repeat
                    && track.path("keepWithNext").asBoolean()
                    && i + 1 < tracks.rows.size()
                    && tracks.rows.get(i + 1).source() != row.source()) {
                locked[i + 1] = true;
            }
            forced[i + 1] = track.path("breakAfter").asBoolean();
            double h = track.path("heightMm").asDouble() * scale;
            var boxes = new ArrayList<Box>();
            for (var p : tracks.resolve(i)) {
                int x = p.column(), end = x + p.width();
                for (int j = x; j < end; j++) {
                    require(cover[j] <= i, "MERGE_CONFLICT");
                    cover[j] = i + p.height();
                    if (j > x) unsafe[j] = true;
                }
                var ink = metrics.ink(p, offsets[end] - offsets[x], scale, i < repeat, row.total());
                double measured = ink.height();
                if (p.value().child() != null) {
                    var child = p.value().child();
                    var nested = child.pages().getFirst();
                    double natural =
                            nested.widths().stream().mapToDouble(Double::doubleValue).sum();
                    double zoom = Math.min(1, (offsets[end] - offsets[x]) / natural);
                    require(zoom >= 0.25, "CHILD_WIDTH");
                    measured = nested.lines().stream().mapToDouble(Line::height).sum() * zoom;
                }
                GridArtwork.Figure figure = null;
                if (p.template().has("chart")) {
                    var cfg = p.template().path("chart");
                    int rows = cfg.at("/floating/rows").asInt(p.height()),
                            cols = cfg.at("/floating/columns").asInt(p.width());
                    require(
                            i + rows <= tracks.rows.size()
                                    && x + cols < offsets.length
                                    && (i >= repeat || i + rows <= repeat)
                                    && p.value().child() == null,
                            "CHART_SPAN");
                    for (int k = i + 1; k < i + rows; k++) locked[k] = true;
                    for (int k = x + 1; k < x + cols; k++) unsafe[k] = true;
                    figure = art.paint(cfg, p.value(), rows, cols);
                    if (!cfg.has("floating")) measured = Math.max(measured, 32 * scale);
                }
                if (p.height() == 1) h = Math.max(h, measured);
                else {
                    int last = i + p.height() - 1;
                    pending[last] = Math.max(pending[last], heights[i] + measured);
                    for (int k = i + 1; k <= last; k++) locked[k] = true;
                }
                var v = p.value();
                if (i >= repeat
                        && p.template().has("breakWhen")
                        && shouldBreak(p.template().path("breakWhen"), v.value())) {
                    forced[i + 1] = true;
                }
                if (v.id().equals(options.contribution)) {
                    found = true;
                    var kind = p.template().at("/content/kind").asText();
                    require(
                            i >= repeat
                                    && ("formula".equals(kind)
                                            || "measure".equals(kind)
                                            || "detailAggregate".equals(kind))
                                    && !"percent".equals(p.template().at("/format/kind").asText()),
                            "PAGE_CONTRIBUTION");
                }
                boxes.add(
                        new Box(
                                v.id(),
                                v.row(),
                                v.column(),
                                x,
                                p.width(),
                                p.height(),
                                v.value(),
                                ink,
                                v.child(),
                                figure));
            }
            h = Math.max(h, pending[i] - heights[i]);
            heights[i + 1] = heights[i] + h;
            lines.add(new Line(i, row.source(), h, boxes));
        }
        require(
                options.contribution == null || found || lines.size() == repeat,
                "PAGE_CONTRIBUTION");
        for (var block : tracks.blocks) block.reserve(lines, locked);
        if (!tracks.blocks.isEmpty()) {
            // The blank designer canvas after a record area must not create header-only sheets.
            int used = tracks.blocks.stream().mapToInt(RecordLanes::bottom).max().orElse(repeat);
            for (int i = used; i < lines.size(); i++) {
                if (forced[i] || forced[i + 1] || locked[i] || !lines.get(i).boxes().isEmpty())
                    used = i + 1;
            }
            lines.subList(used, lines.size()).clear();
            for (int i = 0; i < lines.size(); i++)
                heights[i + 1] = heights[i] + lines.get(i).height();
        }
        int frozen = options.repeatColumns;
        require(frozen < offsets.length, "REPEAT_COLUMN");
        while (unsafe[frozen]) frozen++;
        int first = 0;
        while (first < tracks.columns.size()) {
            int repeated = first == 0 ? 0 : frozen;
            int end = first;
            while (end < tracks.columns.size()
                    && offsets[end + 1] - offsets[first] + offsets[repeated] <= available + 1e-7)
                end++;
            while (end > first && unsafe[end]) end--;
            require(
                    end > first && (first != 0 || end > frozen || end == tracks.columns.size()),
                    "MERGE_TOO_WIDE");
            slices.add(new Slice(first, end, repeated));
            first = end;
        }
    }

    // Project each child page into one parent row, then paginate the expanded rows.
    // Sibling measures stay on the first fragment so page totals count them once.
    private void expandChildren() {
        int[] starts = new int[lines.size() + 1];
        for (int i = 0; i < lines.size(); i++) {
            int count = 1;
            for (var box : lines.get(i).boxes)
                if (box.child != null) count = Math.max(count, box.child.pages.size());
            starts[i + 1] = starts[i] + count;
            require(starts[i + 1] - i - 1 <= 999, "PAGE_LIMIT");
            if (count > 1) {
                int row = i;
                require(i >= repeat && tracks.blocks.stream().noneMatch(lane ->
                                row >= lane.top() && row < lane.bottom()),
                        "CHILD_PAGINATION");
                for (var box : lines.get(i).boxes)
                    require(box.rowspan == 1 && box.figure == null, "CHILD_PAGINATION");
                for (int k = i - 1; k >= 0 && locked[k + 1]; k--)
                    for (var prior : lines.get(k).boxes)
                        require(k + prior.rowspan <= i, "CHILD_PAGINATION");
            }
        }
        int size = starts[lines.size()];
        if (size == lines.size()) return;
        boolean[] breaks = new boolean[size + 1], locks = new boolean[size + 1];
        var source = new ArrayList<>(lines);
        var rows = new ArrayList<>(tracks.rows);
        lines.clear();
        tracks.rows.clear();
        heights = new double[size + 1];
        for (int i = 0; i < source.size(); i++) {
            var line = source.get(i);
            int count = starts[i + 1] - starts[i];
            locks[starts[i + 1]] = locked[i + 1];
            breaks[starts[i + 1]] = forced[i + 1];
            for (int part = 0; part < count; part++) {
                int pos = lines.size();
                tracks.rows.add(rows.get(i));
                double h = part == 0 ? line.height : 0;
                List<Box> boxes = line.boxes;
                if (count > 1) {
                    boxes = new ArrayList<>();
                    if (part > 0) breaks[pos] = true;
                    for (var b : line.boxes) {
                        var child = b.child;
                        if (child == null) {
                            if (part == 0) boxes.add(b);
                            continue;
                        }
                        if (part >= child.pages.size()) continue;
                        var inner = child.pages.get(part);
                        double zoom = Math.min(1, (offsets[b.x + b.colspan] - offsets[b.x])
                                / inner.widths.stream().mapToDouble(Double::doubleValue).sum());
                        require(zoom >= .25, "CHILD_WIDTH");
                        h = Math.max(h, inner.lines.stream().mapToDouble(Line::height).sum() * zoom);
                        var one = new Plan(child.width, child.height, child.left, child.right,
                                child.top, child.bottom, child.headerHeight, child.footerHeight,
                                child.scale, child.repeat, child.digest, List.of(inner),
                                child.imprint, child.chartPreview);
                        var text = new StringJoiner("\n");
                        for (var detail : inner.lines) {
                            var values = new StringJoiner(" · ");
                            for (var field : detail.boxes) values.add(Objects.toString(field.raw, ""));
                            text.add(values.toString());
                        }
                        boxes.add(new Box(b.id, b.row, b.column, b.x, b.colspan, 1,
                                text.toString(), b.ink, one, null));
                    }
                }
                lines.add(new Line(pos, line.track, h, boxes));
                heights[pos + 1] = heights[pos] + h;
            }
        }
        locked = locks;
        forced = breaks;
        tracks.groupEnds.replaceAll((key, end) -> starts[Math.min(end, source.size())]);
        tracks.blocks.replaceAll(b -> new RecordLanes(starts[b.top()], b.left(), b.width(),
                b.count(), b.lanes(), b.depth(), b.across()));
    }

    private boolean fits(int first, int end) {
        return (limit == 0 || end - first <= limit) && heights[end] - heights[first] <= body + 1e-7;
    }

    private List<Segment> paginate() {
        var result = new ArrayList<Segment>();
        if (lines.size() == repeat) return List.of(new Segment(repeat, repeat, "empty"));
        for (int start = repeat; start < lines.size(); ) {
            int end = start;
            String reason = "end";
            while (end < lines.size()) {
                if (!fits(start, end + 1)) {
                    reason = limit > 0 && end - start >= limit ? "rows" : "height";
                    break;
                }
                if (start < end && page.path("keepGroup").asBoolean()) {
                    boolean move = false;
                    for (int group : tracks.rows.get(end).groups()) {
                        if (tracks.rows.get(end - 1).groups().contains(group)) continue;
                        int last = tracks.groupEnds.get(group);
                        if (fits(end, last) && !fits(start, last)) {
                            move = true;
                            break;
                        }
                    }
                    if (move && !locked[end]) {
                        reason = "group";
                        break;
                    }
                }
                end++;
                if (forced[end]) {
                    reason = "manual";
                    break;
                }
            }
            while (end > start && locked[end]) end--;
            require(end > start, "KEEP_TOO_LARGE");
            result.add(new Segment(start, end, reason));
            require((long) result.size() * slices.size() <= 1000, "PAGE_LIMIT");
            start = end;
        }
        return result;
    }

    private List<Label> labels(String name, int n, int count) {
        return labels(doc, date, name, n, count);
    }

    static List<Label> labels(JsonNode doc, String date, String name, int n, int count) {
        var labels = new ArrayList<Label>();
        var band = doc.path("bands").path(name);
        var variants = band.path("variants");
        String pattern =
                n == 1 && variants.has("first")
                        ? "first"
                        : n == count && variants.has("last") ? "last" : n % 2 == 1 ? "odd" : "even";
        for (var item : variants.has(pattern) ? variants.path(pattern) : band.path("items")) {
            require(!"image".equals(item.path("kind").asText()), "IMAGE_REQUIRED");
            String value =
                    switch (item.path("token").asText()) {
                        case "title" -> doc.path("title").asText();
                        case "runDate" -> date;
                        case "pageNumber" -> String.valueOf(n);
                        case "pageCount" -> String.valueOf(count);
                        default -> item.path("text").asText();
                    };
            labels.add(new Label(value, item.path("align").asText()));
        }
        return labels;
    }

    private Plan plan(String digest, List<Cell> instances) {
        var segments = paginate();
        int count = segments.size() * slices.size();
        List<Page> pages = new ArrayList<>();
        BigDecimal running = BigDecimal.ZERO;
        int slots = 0;
        for (var segment : segments) {
            for (var block : tracks.blocks) block.balance(lines, segment.first, segment.end);
            for (var slice : slices) {
                var brought = running;
                var total = BigDecimal.ZERO;
                int n = pages.size() + 1;
                List<Double> widths = new ArrayList<>();
                for (int i = 0; i < slice.end; i++)
                    if (i < slice.repeated || i >= slice.first)
                        widths.add(offsets[i + 1] - offsets[i]);
                List<Line> part = new ArrayList<>();
                for (int i = 0; i < segment.end; ) {
                    if (i == repeat) i = segment.first;
                    var line = lines.get(i++);
                    slots += widths.size();
                    require(slots <= 2_000_000, "PAGE_LIMIT");
                    List<Box> cells = new ArrayList<>();
                    for (var b : line.boxes) {
                        if (b.x >= slice.end || b.x >= slice.repeated && b.x < slice.first)
                            continue;
                        // A repeated header or frozen column is a visual copy, not a new fact.
                        if (i > repeat && b.x >= slice.first && b.id.equals(options.contribution)
                                && b.raw != null) {
                            require(b.ink.numeric(), "PAGE_CONTRIBUTION");
                            total = total.add(new BigDecimal(b.raw));
                        }
                        int pos = b.x < slice.repeated ? b.x : b.x - slice.first + slice.repeated;
                        cells.add(
                                new Box(
                                        b.id, b.row, b.column, pos, b.colspan, b.rowspan, b.raw,
                                        b.ink, b.child, b.figure));
                    }
                    part.add(new Line(line.index, line.track, line.height, cells));
                }
                running = running.add(total);
                pages.add(
                        new Page(
                                n,
                                (n - 1) / slices.size() + 1,
                                (n - 1) % slices.size() + 1,
                                widths,
                                part,
                                labels("header", n, count),
                                labels("footer", n, count),
                                options.contribution == null ? null : brought.toPlainString(),
                                options.contribution == null ? null : total.toPlainString(),
                                options.contribution == null ? null : running.toPlainString(),
                                segment.reason,
                                null));
            }
        }
        return new Plan(
                width,
                height,
                left,
                right,
                top,
                bottom,
                header,
                footer,
                scale,
                repeat,
                digest,
                pages,
                Imprint.resolve(doc, width, height, pages, instances),
                null);
    }
}

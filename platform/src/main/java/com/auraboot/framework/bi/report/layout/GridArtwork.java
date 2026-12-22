package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.auraboot.framework.bi.report.compiler.ChartRanges;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.awt.*;
import java.math.BigDecimal;
import java.util.*;
import java.util.List;

/** Resolve post-formula values before pagination. PNG and hit targets use one coordinate system. */
public final class GridArtwork {
    public record Hit(int series, int index, int x, int y, int w, int h) {}

    @Schema(name = "GridArtworkSource")
    public record Source(String id, List<Object> row, List<Object> col) {
        static Source of(Cell v) {
            return new Source(v.id(), v.row(), v.column());
        }
    }

    public record Figure(
            List<List<Source>> sources,
            int rows,
            int columns,
            int layer,
            String title,
            List<String> categories,
            List<PaperLayout.PlotSeries> series,
            String stack,
            String threshold,
            String rightThreshold,
            boolean labels,
            List<Hit> hits,
            String png) {}

    record Placement(int row, int col, Figure figure) {}

    static List<Placement> ordered(PaperLayout.Page page) {
        var items = new ArrayList<Placement>();
        for (int i = 0; i < page.lines().size(); i++)
            for (var b : page.lines().get(i).boxes())
                if (b.figure() != null) items.add(new Placement(i, b.x(), b.figure()));
        items.sort(Comparator.comparingInt(item -> item.figure.layer));
        return items;
    }

    private final BlockGraphics graphics = new BlockGraphics();
    private final Map<String, List<Cell>> byId = new HashMap<>();
    private final ChartRanges ranges;
    private int remaining = 4000000;

    private final ChartPreview preview;

    GridArtwork(JsonNode doc, List<Cell> values) {
        this(doc, values, null);
    }

    GridArtwork(JsonNode doc, List<Cell> values, ChartPreview preview) {
        this.preview = preview;
        if (doc.path("layout").findValues("chart").isEmpty()) {
            ranges = null;
            return;
        }
        ranges = new ChartRanges(doc);
        for (var v : values) byId.computeIfAbsent(v.id(), k -> new ArrayList<>()).add(v);
    }

    private boolean compatible(List<Object> a, List<Object> b) {
        int n = Math.min(a.size(), b.size());
        return a.subList(0, n).equals(b.subList(0, n));
    }

    private List<Cell> select(Cell anchor, String id) {
        var out = new ArrayList<Cell>();
        for (var v : byId.getOrDefault(id, List.of())) {
            require(--remaining >= 0, "CHART_LIMIT");
            if (compatible(anchor.row(), v.row()) && compatible(anchor.column(), v.column()))
                out.add(v);
        }
        return out;
    }

    private record Key(List<Object> row, List<Object> col) {}

    Figure paint(JsonNode cfg, Cell anchor, int rows, int columns) {
        String category = cfg.path("category").asText();
        var cats = ranges.vector(category, cfg.path("categoryEnd").asText(category));
        var groups = cats.stream().map(id -> select(anchor, id)).toList();
        var labels =
                groups.stream()
                        .flatMap(List::stream)
                        .map(v -> Objects.toString(v.value(), ""))
                        .toList();
        require(labels.size() <= 80, "CHART_LIMIT");
        String title = cfg.path("title").asText("");
        if (cfg.has("titleCell")) {
            var t = select(anchor, cfg.path("titleCell").asText());
            if (!t.isEmpty()) title += Objects.toString(t.getFirst().value(), "");
        }
        var sources = new ArrayList<List<Source>>();
        sources.add(groups.stream().flatMap(List::stream).map(Source::of).toList());
        var series = new ArrayList<PaperLayout.PlotSeries>();
        for (var s : cfg.path("series")) {
            String start = s.path("source").asText();
            var ids = ranges.vector(start, s.path("end").asText(start));
            var refs = new ArrayList<Source>();
            sources.add(refs);
            var values = new ArrayList<String>();
            for (int i = 0; i < ids.size(); i++) {
                var entries = select(anchor, ids.get(i));
                var byKey = new HashMap<Key, Cell>();
                for (var v : entries) byKey.put(new Key(v.row(), v.column()), v);
                for (var c : groups.get(i)) {
                    var key = new Key(c.row(), c.column());
                    var match = byKey.getOrDefault(key, byKey.get(new Key(List.of(), List.of())));
                    refs.add(
                            match == null
                                    ? new Source(ids.get(i), c.row(), c.column())
                                    : Source.of(match));
                    String v = match == null ? null : match.value();
                    values.add(v == null || v.isBlank() ? null : v);
                }
            }
            series.add(
                    new PaperLayout.PlotSeries(
                            s.path("label").asText(),
                            s.path("mark").asText(),
                            s.path("color").asText(),
                            s.path("axis").asText(),
                            values));
        }

        var stack = cfg.path("stack").asText("none");
        String heading = title;
        java.util.function.Supplier<ChartPreview.Raster> paint =
                () -> {
                    var hits = new ArrayList<Hit>();
                    var png =
                            graphics.draw(
                                    800,
                                    400,
                                    g -> draw(g, heading, labels, series, stack, cfg, hits));
                    return new ChartPreview.Raster(png, List.copyOf(hits));
                };
        var raster =
                preview == null
                        ? paint.get()
                        : preview.render(anchor, List.of(cfg, heading, labels, series), paint);
        return new Figure(
                sources,
                rows,
                columns,
                cfg.at("/floating/layer").asInt(),
                title,
                labels,
                series,
                stack,
                cfg.path("threshold").asText(null),
                cfg.path("rightThreshold").asText(null),
                cfg.path("labels").asBoolean(),
                raster.hits(),
                raster.png());
    }

    private static double number(String s) {
        try {
            double d = new BigDecimal(s).doubleValue();
            require(Double.isFinite(d) && Math.abs(d) < 1e100, "CHART_VALUE");
            return d;
        } catch (NumberFormatException e) {
            require(false, "CHART_VALUE");
            return 0;
        }
    }

    private static String tick(double d) {
        return String.format(Locale.ROOT, "%.4g", d);
    }

    private static int y(double value, double min, double max) {
        return 348 - (int) Math.round((value - min) * 264 / (max - min));
    }

    private static void draw(
            Graphics2D g,
            String title,
            List<String> labels,
            List<PaperLayout.PlotSeries> series,
            String stack,
            JsonNode cfg,
            List<Hit> hits) {
        g.setColor(Color.WHITE);
        g.fillRect(0, 0, 800, 400);
        g.setColor(Color.DARK_GRAY);
        g.drawString(title, 16, 21);
        int n = labels.size(), m = series.size();
        if (n == 0) {
            g.drawString("—", 393, 200);
            return;
        }
        boolean stacked = !stack.equals("none");
        double[][] sums = new double[4][n],
                base = new double[m][n],
                top = new double[m][n],
                totals = new double[4][n];
        double[] min = {0, 0}, max = {0, 0};
        int bars = 0;
        boolean right = cfg.has("rightThreshold");
        var barAxes = new TreeSet<String>();
        for (var s : series) {
            if (s.axis().equals("right")) right = true;
            if (!s.mark().equals("bar")) continue;
            bars++;
            barAxes.add(s.axis());
            for (int i = 0; i < n; i++)
                if (s.values().get(i) != null) {
                    double v = number(s.values().get(i));
                    totals[(s.axis().equals("left") ? 0 : 2) + (v < 0 ? 1 : 0)][i] += Math.abs(v);
                }
        }
        for (int j = 0; j < m; j++) {
            var s = series.get(j);
            int a = s.axis().equals("left") ? 0 : 1;
            for (int i = 0; i < n; i++)
                if (s.values().get(i) != null) {
                    double v = number(s.values().get(i));
                    int k = a * 2 + (v < 0 ? 1 : 0);
                    if (stacked && s.mark().equals("bar")) {
                        if (stack.equals("percent"))
                            v = totals[k][i] == 0 ? 0 : v / totals[k][i] * 100;
                        base[j][i] = sums[k][i];
                        sums[k][i] += v;
                    }
                    top[j][i] = base[j][i] + v;
                    max[a] = Math.max(max[a], top[j][i]);
                    min[a] = Math.min(min[a], top[j][i]);
                }
        }
        String[] limits = {
            cfg.path("threshold").asText(null), cfg.path("rightThreshold").asText(null)
        };
        for (int a = 0; a < 2; a++)
            if (limits[a] != null) {
                double v = number(limits[a]);
                min[a] = Math.min(min[a], v);
                max[a] = Math.max(max[a], v);
            }
        for (int a = 0; a < 2; a++) if (min[a] == max[a]) max[a] = 1;
        g.setFont(g.getFont().deriveFont(13f));
        for (int i = 0; i <= 4; i++) {
            int h = 348 - i * 66;
            g.setColor(new Color(226, 232, 240));
            g.drawLine(84, h, 716, h);
            g.setColor(Color.DARK_GRAY);
            for (int a = 0; a < (right ? 2 : 1); a++)
                g.drawString(tick(min[a] + (max[a] - min[a]) * i / 4), a == 0 ? 3 : 720, h + 5);
        }
        var captions = new ArrayList<Caption>();
        double step = 632.0 / n;
        for (int i = 0; i < n; i += Math.max(1, (int) Math.ceil(70 / step))) {
            String label =
                    fit(g, labels.get(i), Math.min(116, (int) (step * Math.ceil(70 / step)) - 4));
            g.setColor(Color.DARK_GRAY);
            g.drawString(
                    label,
                    (int) (84 + (i + .5) * step) - g.getFontMetrics().stringWidth(label) / 2,
                    376);
        }
        int ordinal = 0;
        for (int j = 0; j < m; j++) {
            var s = series.get(j);
            int a = s.axis().equals("left") ? 0 : 1;
            boolean bar = s.mark().equals("bar");
            g.setColor(Color.decode(s.color()));
            g.setStroke(new BasicStroke(3));
            g.drawString(
                    fit(g, s.label(), 98) + (a == 1 ? " (R)" : ""),
                    16 + j % 6 * 130,
                    44 + j / 6 * 16);
            int last = -1;
            for (int i = 0; i < n; i++) {
                if (s.values().get(i) == null) {
                    last = -1;
                    continue;
                }
                int x = (int) (84 + (i + .5) * step), h = y(top[j][i], min[a], max[a]);
                if (bar) {
                    double w = step * .75 / (stacked ? barAxes.size() : bars);
                    int slot = stacked ? (a == 1 && barAxes.contains("left") ? 1 : 0) : ordinal;
                    int l = (int) (x - step * .375 + slot * w), b = y(base[j][i], min[a], max[a]);
                    int height = Math.abs(b - h), width = Math.max(1, (int) w);
                    g.fillRect(l, Math.min(h, b), width, height);
                    hits.add(new Hit(j, i, l, Math.min(h, b), width, Math.max(3, height)));
                    x = l + width / 2;
                } else {
                    if (last >= 0) g.drawLine((int) (84 + (i - .5) * step), last, x, h);
                    g.fillOval(x - 5, h - 5, 10, 10);
                    last = h;
                    hits.add(new Hit(j, i, x - 7, h - 7, 14, 14));
                }
                if (cfg.path("labels").asBoolean())
                    captions.add(new Caption(s.values().get(i), x, h, g.getColor()));
            }
            if (bar) ordinal++;
        }

        // Draw limits over the marks. Opposite ends remain legible for coincident limits.
        var occupied = new ArrayList<Rectangle>();
        for (int a = 0; a < 2; a++)
            if (limits[a] != null) {
                int h = y(number(limits[a]), min[a], max[a]);
                Color color = Color.decode(a == 0 ? "#be123c" : "#7e22ce");
                g.setColor(color);
                g.setStroke(
                        new BasicStroke(
                                2,
                                BasicStroke.CAP_BUTT,
                                BasicStroke.JOIN_MITER,
                                10,
                                new float[] {7, 7},
                                a * 7));
                g.drawLine(84, h, 716, h);
                String text = (a == 0 ? "L " : "R ") + fit(g, limits[a], 230);
                int w = g.getFontMetrics().stringWidth(text) + 10;
                Rectangle badge = new Rectangle(a == 0 ? 84 : 716 - w, h - 10, w, 20);
                occupied.add(badge);
                g.fillRoundRect(badge.x, badge.y, w, 20, 5, 5);
                g.setColor(Color.WHITE);
                g.drawString(text, badge.x + 5, h + 5);
            }
        for (var hit : hits)
            if (series.get(hit.series()).mark().equals("line"))
                occupied.add(new Rectangle(hit.x(), hit.y(), hit.w(), hit.h()));
        for (var c : captions) {
            var box =
                    place(
                            c.x,
                            c.y,
                            g.getFontMetrics().stringWidth(c.value) + 6,
                            c.value.startsWith("-"),
                            occupied);
            if (box == null) continue;
            occupied.add(box);
            g.setColor(new Color(255, 255, 255, 225));
            g.fillRoundRect(box.x, box.y, box.width, box.height, 4, 4);
            g.setColor(c.color.darker());
            g.drawString(c.value, box.x + 3, box.y + 14);
        }
    }

    private record Caption(String value, int x, int y, Color color) {}

    static Rectangle place(int x, int y, int width, boolean negative, List<Rectangle> occupied) {
        if (width > 632) return null;
        int left = Math.clamp(x - width / 2, 84, 716 - width);
        for (int distance : new int[] {18, -18, 39, -39}) {
            int top = y + (negative ? distance : -distance) - 10;
            if (top < 65 || top + 20 > 362) continue;
            var rect = new Rectangle(left, top, width, 20);
            if (occupied.stream().noneMatch(rect::intersects)) return rect;
        }
        return null;
    }

    private static String fit(Graphics2D g, String value, int width) {
        var metrics = g.getFontMetrics();
        if (metrics.stringWidth(value) <= width) return value;
        int end = 0;
        while (end < value.length()) {
            int next = value.offsetByCodePoints(end, 1);
            if (metrics.stringWidth(value.substring(0, next) + "…") > width) break;
            end = next;
        }
        return value.substring(0, end) + "…";
    }
}

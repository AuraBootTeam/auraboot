package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.math.*;
import java.util.*;

/** Resolve effects against logical instances before pagination. First writer wins per attribute. */
public final class ConditionalFormat {
    public record Marks(double start, double end, String bar, String icon, String tint) {}

    record Effect(String style, JsonNode properties, Marks marks) {}

    private record Domain(BigDecimal lo, BigDecimal hi) {
        Domain add(Domain d) {
            return new Domain(lo.min(d.lo), hi.max(d.hi));
        }

        double position(BigDecimal value) {
            if (hi.compareTo(lo) == 0) return .5;
            return value.max(lo)
                    .min(hi)
                    .subtract(lo)
                    .divide(hi.subtract(lo), MathContext.DECIMAL64)
                    .doubleValue();
        }
    }

    private final Map<String, Domain> domains = new HashMap<>();
    private final Map<String, JsonNode> styles = new HashMap<>();

    ConditionalFormat(JsonNode doc, List<Cell> instances) {
        for (var s : doc.path("styles")) styles.put(s.path("id").asText(), s);
        var groups = new HashMap<String, Set<String>>();
        for (var c : doc.at("/layout/cells")) {
            String id = c.path("id").asText();
            for (var rule : c.path("rules"))
                if (rule.has("visual"))
                    groups.computeIfAbsent(id, key -> new HashSet<>())
                            .add(rule.path("domainId").asText(id));
        }
        if (!groups.isEmpty())
            for (var v : instances) {
                var keys = groups.get(v.id());
                if (keys == null) continue;
                var n = number(v.value());
                if (n != null)
                    for (String key : keys) domains.merge(key, new Domain(n, n), Domain::add);
            }
    }

    private static BigDecimal number(String raw) {
        if (raw == null || raw.length() > 256 || !raw.matches("[+-]?[0-9]+(?:[.][0-9]+)?"))
            return null;
        return new BigDecimal(raw);
    }

    public static boolean matches(JsonNode rule, String raw, int mask, int i) {
        if (rule.path("disabled").asBoolean()) return false;
        return switch (rule.path("op").asText()) {
            case "always" -> true;
            case "formula" -> (mask & (1 << i)) != 0;
            default -> {
                var n = number(raw);
                yield n != null && PrintMetrics.matches(n, rule);
            }
        };
    }

    static String hidden(GridTracks.Positioned p) {
        int i = 0;
        for (var r : p.template().path("rules")) {
            var v = p.value();
            if (!matches(r, v.value(), v.conditions(), i++)) continue;
            if (r.has("hide")) return r.path("hide").asText();
            if (r.path("stop").asBoolean()) break;
        }
        return "";
    }

    private static String mix(String a, String b, double ratio) {
        int x = Integer.parseInt(a.substring(1), 16),
                y = Integer.parseInt(b.substring(1), 16),
                rgb = 0;
        for (int s = 0; s <= 16; s += 8)
            rgb |= (int) Math.round(((x >> s) & 255) * (1 - ratio) + ((y >> s) & 255) * ratio) << s;
        return String.format(Locale.ROOT, "#%06X", rgb);
    }

    private static void inherit(ObjectNode out, JsonNode style) {
        if (style != null)
            style.fields()
                    .forEachRemaining(
                            e -> {
                                if (!out.has(e.getKey())) out.set(e.getKey(), e.getValue());
                            });
    }

    Effect apply(JsonNode c, Cell v) {
        String base = c.path("style").asText(), style = null, bar = null, icon = null, tint = null;
        if (c.path("rules").isEmpty())
            return new Effect(base, styles.getOrDefault(base, MissingNode.getInstance()), null);
        var props = JsonNodeFactory.instance.objectNode();
        int i = 0;
        double start = 0, end = 0;
        for (var r : c.path("rules")) {
            if (!matches(r, v.value(), v.conditions(), i++)) continue;
            if (r.has("style")) {
                var id = r.path("style").asText();
                if (style == null) style = id;
                inherit(props, styles.get(id));
            }
            var n = r.has("visual") ? number(v.value()) : null;
            if (n != null) {
                Domain d =
                        r.has("minimum")
                                ? new Domain(
                                        new BigDecimal(r.path("minimum").asText()),
                                        new BigDecimal(r.path("maximum").asText()))
                                : domains.getOrDefault(
                                        r.path("domainId").asText(v.id()), new Domain(n, n));
                boolean scale = "scale".equals(r.path("visual").asText());
                String low = r.path("low").asText(scale ? "#FCE0DC" : "#DC524A"),
                        mid = r.path("mid").asText("#FFE8A3"),
                        high = r.path("high").asText(scale ? "#CCF3E5" : "#149479");
                double pos = d.position(n);
                switch (r.path("visual").asText()) {
                    case "scale" -> {
                        if (!props.has("fill"))
                            props.put(
                                    "fill",
                                    pos < .5
                                            ? mix(low, mid, pos * 2)
                                            : mix(mid, high, pos * 2 - 1));
                    }
                    case "bar" -> {
                        if (bar == null) {
                            if (!r.has("minimum"))
                                d = d.add(new Domain(BigDecimal.ZERO, BigDecimal.ZERO));
                            double zero = d.position(BigDecimal.ZERO), x = d.position(n);
                            start = Math.min(zero, x);
                            end = Math.max(zero, x);
                            bar = n.signum() < 0 ? low : high;
                        }
                    }
                    case "icons" -> {
                        if (icon == null) {
                            int level = pos < 1d / 3 ? 0 : pos < 2d / 3 ? 1 : 2;
                            if (r.has("cuts")) {
                                var value =
                                        r.path("absoluteCuts").asBoolean()
                                                ? n
                                                : BigDecimal.valueOf(pos * 100);
                                level =
                                        value.compareTo(new BigDecimal(r.at("/cuts/0").asText()))
                                                        < 0
                                                ? 0
                                                : value.compareTo(
                                                                        new BigDecimal(
                                                                                r.at("/cuts/1")
                                                                                        .asText()))
                                                                < 0
                                                        ? 1
                                                        : 2;
                            }
                            icon =
                                    "lights".equals(r.path("icons").asText())
                                            ? "light"
                                            : List.of("down", "flat", "up").get(level);
                            tint = List.of(low, r.path("mid").asText("#CC8500"), high).get(level);
                        }
                    }
                }
            }
            if (r.path("stop").asBoolean()) break;
        }
        inherit(props, styles.get(base));
        return new Effect(
                style == null ? base : style,
                props,
                bar == null && icon == null ? null : new Marks(start, end, bar, icon, tint));
    }

    // Re-index both axes and the surviving portion of merged cells before measurement.
    static int compact(GridTracks t, JsonNode grid, int repeat) {
        require(repeat <= t.rows.size(), "REPEAT_HEADER");
        if (grid.has("printArea") || !grid.findValues("hide").isEmpty()) {
            var rows = new BitSet();
            var cols = new BitSet();
            if (grid.has("printArea")) {
                var area = grid.path("printArea");
                int top = index(grid.path("rows"), area, "firstRow"),
                        bottom = index(grid.path("rows"), area, "lastRow");
                int left = index(grid.path("columns"), area, "firstColumn"),
                        right = index(grid.path("columns"), area, "lastColumn");
                require(top <= bottom && left <= right, "PRINT_AREA");
                for (int i = 0; i < t.rows.size(); i++)
                    if (t.rows.get(i).source() < top || t.rows.get(i).source() > bottom)
                        rows.set(i);
                for (int x = 0; x < t.columns.size(); x++)
                    if (t.columns.get(x).source() < left || t.columns.get(x).source() > right)
                        cols.set(x);
            }
            var all = new ArrayList<List<GridTracks.Positioned>>();
            for (int y = 0; y < t.rows.size(); y++) {
                var line = t.resolve(y);
                all.add(line);
                for (var p : line)
                    switch (hidden(p)) {
                        case "row" -> rows.set(y);
                        case "column" -> cols.set(p.column());
                    }
            }
            t.composite = all;
            if (rows.isEmpty() && cols.isEmpty()) return repeat;
            var ys = offsets(rows, t.rows.size());
            var xs = offsets(cols, t.columns.size());
            require(ys[t.rows.size()] > 0 && xs[t.columns.size()] > 0, "RULE_EMPTY_GRID");
            t.blocks.replaceAll(
                    b -> {
                        require(
                                ys[b.bottom()] - ys[b.top()] == b.bottom() - b.top()
                                        && xs[b.left() + b.lanes() * b.width()] - xs[b.left()]
                                                == b.lanes() * b.width(),
                                "RULE_LANE");
                        return new RecordLanes(
                                ys[b.top()],
                                xs[b.left()],
                                b.width(),
                                b.count(),
                                b.lanes(),
                                b.depth(),
                                b.across());
                    });
            var visible = new ArrayList<List<GridTracks.Positioned>>();
            for (int i = 0; i < ys[t.rows.size()]; i++) visible.add(new ArrayList<>());
            for (int y = 0; y < all.size(); y++)
                for (var p : all.get(y)) {
                    int x = p.column();
                    if (xs[x + p.width()] == xs[x] || ys[y + p.height()] == ys[y]) continue;
                    visible.get(ys[y])
                            .add(
                                    new GridTracks.Positioned(
                                            p.template(),
                                            p.value(),
                                            xs[x],
                                            xs[x + p.width()] - xs[x],
                                            ys[y + p.height()] - ys[y]));
                }
            t.groupEnds.replaceAll((k, v) -> ys[v]);
            filter(t.rows, rows);
            filter(t.columns, cols);
            t.composite = visible;
            return ys[repeat];
        }
        return repeat;
    }

    private static int index(JsonNode nodes, JsonNode area, String key) {
        for (int i = 0; i < nodes.size(); i++)
            if (nodes.get(i).path("id").equals(area.path(key))) return i;
        throw new IllegalArgumentException("PRINT_AREA");
    }

    private static int[] offsets(BitSet hidden, int size) {
        int[] result = new int[size + 1];
        for (int i = 0; i < size; i++) result[i + 1] = result[i] + (hidden.get(i) ? 0 : 1);
        return result;
    }

    private static <T> void filter(List<T> items, BitSet hidden) {
        int write = 0;
        for (int i = 0; i < items.size(); i++) if (!hidden.get(i)) items.set(write++, items.get(i));
        items.subList(write, items.size()).clear();
    }
}

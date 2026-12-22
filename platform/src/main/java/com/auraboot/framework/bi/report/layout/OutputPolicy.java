package com.auraboot.framework.bi.report.layout;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

/** Static output capabilities. Only display labels and modes enter the sealed reader. */
public final class OutputPolicy {
    private OutputPolicy() {}

    @io.swagger.v3.oas.annotations.media.Schema(name = "ReportOutputChart")
    public record Chart(String title, String mode, String reason) {}

    private static String text(JsonNode node, String key) {
        return node.path(key).asText("");
    }

    static String source(JsonNode doc, PaperLayout.Options options) {
        String override = options == null ? null : options.contribution();
        String source = override == null ? text(doc.path("page"), "subtotalSource") : override;
        if (source.isEmpty()) return null;
        PaperLayout.require(validSource(doc, source), "PAGE_CONTRIBUTION");
        return source;
    }

    public static boolean validSource(JsonNode doc, String source) {
        var layout = doc.path("layout");
        if ("block".equals(text(layout, "kind"))) {
            for (var block : layout.path("blocks")) {
                if (!"table".equals(text(block, "kind"))) continue;
                for (var column : block.path("columns")) {
                    String field = text(column, "field");
                    if (!(text(block, "id") + ":" + field).equals(source)) continue;
                    for (var dataset : doc.path("datasets"))
                        if (text(dataset, "id").equals(text(block, "dataset")))
                            for (var f : dataset.path("fields"))
                                if (field.equals(text(f, "id")))
                                    return Set.of("integer", "decimal").contains(text(f, "type"))
                                            && !"percent".equals(text(column.path("format"), "kind"));
                }
            }
        } else {
            for (var cell : layout.path("cells"))
                if (source.equals(text(cell, "id"))
                        && Set.of("formula", "measure", "detailAggregate")
                                .contains(text(cell.path("content"), "kind"))
                        && !"percent".equals(text(cell.path("format"), "kind"))) {
                    int i = 0;
                    for (var row : layout.path("rows")) {
                        if (text(row, "id").equals(text(cell, "row")))
                            return i >= layout.path("repeatHeaderRows").asInt();
                        i++;
                    }
                }
        }
        return false;
    }

    static int capacity(String shape, boolean legend, double height) {
        int px = (int) (height * 6);
        return switch (shape) {
            case "pie", "donut" -> legend ? Math.min(80, (px - 10) / 24) : 80;
            case "horizontalBar" -> Math.min(80, (px - (legend ? 86 : 55)) / 10);
            default -> 80;
        };
    }

    private static boolean matches(JsonNode live, JsonNode block, Map<String, JsonNode> measures) {
        if (!text(live, "dataset").equals(text(block, "dataset"))
                || !live.at("/levels/0").asText().equals(text(block, "category"))) return false;
        for (var series : block.path("series")) {
            var m = measures.get(text(series, "measure"));
            var shape = text(block, "shape");
            if (m != null && text(m, "field").equals(text(live, "field"))
                    && text(m, "op").equals(text(live, "aggregate"))
                    && text(live, "mark").equals("cartesian".equals(shape)
                            ? text(series, "mark") : shape)) return true;
        }
        return false;
    }

    public static boolean satisfies(JsonNode doc, List<Chart> charts) {
        return !doc.at("/page/requireCharts").asBoolean()
                || (!charts.isEmpty() && charts.stream().allMatch(
                        c -> "native".equals(c.mode()) || "image".equals(c.mode())));
    }

    public static List<Chart> charts(JsonNode doc) {
        return charts(doc, null);
    }

    private static Chart projected(String title, String mode, String id, Set<String> drawn) {
        return drawn == null || drawn.contains(id)
                ? new Chart(title, mode, "")
                : new Chart(title, "detail", "missing");
    }

    static List<Chart> charts(JsonNode doc, PaperLayout.Plan plan) {
        Set<String> drawn = plan == null ? null : new HashSet<>();
        if (plan != null)
            for (var page : plan.pages())
                for (var line : page.lines()) {
                    if (line.plot() != null) drawn.add(line.component());
                    for (var box : line.boxes())
                        if (box.figure() != null) drawn.add(box.id());
                }
        var charts = new ArrayList<Chart>();
        var measures = new HashMap<String, JsonNode>();
        doc.path("measures").forEach(m -> measures.put(text(m, "id"), m));
        var limits = new HashMap<String, Integer>();
        for (var ds : doc.path("datasets"))
            if ("analysis".equals(ds.at("/source/kind").asText()))
                limits.put(text(ds, "id"), ds.at("/source/query/limit").asInt());
        var blocks = new ArrayList<JsonNode>();
        for (var b : doc.at("/layout/blocks")) {
            if (!"chart".equals(text(b, "kind"))) continue;
            blocks.add(b);
            boolean overflow = limits.getOrDefault(text(b, "dataset"), 0)
                    > capacity(text(b, "shape"), b.path("legend").asBoolean(),
                            b.path("heightMm").asDouble());
            var title = b.path("title").asText(text(b, "id"));
            charts.add(overflow ? new Chart(title, "blocked", "capacity")
                    : projected(title, "image", text(b, "id"), drawn));
        }
        for (var tab : WorkbookGrid.ordered(doc))
            for (var c : tab.at("/layout/cells"))
                if (c.has("chart"))
                    charts.add(projected(c.at("/chart/title").asText(text(c, "id")),
                            "native", text(c, "id"), drawn));
        for (var live : doc.path("charts")) {
            if (blocks.stream().anyMatch(b -> matches(live, b, measures))) continue;
            var shape = text(live, "mark");
            boolean overflow = limits.getOrDefault(text(live, "dataset"), 0)
                    > capacity(shape, true, 60);
            charts.add(new Chart(text(live, "title"), "detail",
                    overflow ? "capacity" : "interactive"));
        }
        return List.copyOf(charts);
    }
}

package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.*;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.util.*;

/** Split the computed graph back into independent paper plans. */
public final class BookLayout {
    private BookLayout() {}

    @Schema(name = "BookLayoutFrame")
    public record Frame(
            String name,
            Plan paper,
            int frozenRows,
            int frozenColumns,
            Map<String, JsonNode> formulas) {}

    private static Plan withPages(Plan p, List<Page> pages) {
        return new Plan(
                p.width(),
                p.height(),
                p.left(),
                p.right(),
                p.top(),
                p.bottom(),
                p.headerHeight(),
                p.footerHeight(),
                p.scale(),
                p.repeat(),
                p.digest(),
                pages,
                p.imprint(),
                null);
    }

    public static Plan paper(Plan plan, Page page) {
        return page.frame() == null ? plan : page.frame().paper();
    }

    static String pageName(String name, int index, Set<String> occupied) {
        if (index == 1) return name;
        while (true) {
            String suffix = " (" + (index++) + ")";
            int end = Math.min(name.length(), 31 - suffix.length());
            if (Character.isHighSurrogate(name.charAt(end - 1))) end--;
            String candidate = name.substring(0, end) + suffix;
            if (occupied.add(candidate)) return candidate;
        }
    }

    // A repeated A1:A1 template can be exported if all of its instances form one
    // contiguous track. Other expanded rectangles may contain unrelated instances.
    private static boolean singleTrackRanges(JsonNode n) {
        if ("range".equals(n.path("kind").asText()))
            return n.at("/start/cell").equals(n.at("/end/cell"));
        for (var child : n) if (!singleTrackRanges(child)) return false;
        return true;
    }

    static Plan render(
            JsonNode doc, List<Cell> values, String digest, Options options, GridArtwork art) {
        var pages = new ArrayList<Page>();
        var occupied = new TreeSet<String>(String.CASE_INSENSITIVE_ORDER);
        var sheets = WorkbookGrid.ordered(doc);

        for (var tab : sheets) occupied.add(tab.at("/layout/sheet/name").asText());
        // Excel must not recalculate a reduced range from a different set of visible cells.
        boolean straightTracks =
                sheets.stream()
                        .map(tab -> tab.path("layout"))
                        .noneMatch(
                                grid ->
                                        !grid.findValues("hide").isEmpty()
                                                || !grid.path("regions").isEmpty()
                                                || !grid.path("analytics").isEmpty());
        boolean stableRanges =
                sheets.stream()
                        .noneMatch(
                                tab -> {
                                    var grid = tab.path("layout");
                                    return !grid.findValues("hide").isEmpty()
                                            || !grid.path("regions").isEmpty()
                                            || !grid.findValues("expand").isEmpty();
                                });
        for (var tab : sheets) {
            var g = tab.path("layout");
            String name = g.at("/sheet/name").asText();
            ObjectNode local = doc.deepCopy();
            ObjectNode grid = g.deepCopy();
            grid.remove(List.of("tabs", "sheet"));
            local.set("layout", grid);
            local.set("page", tab.path("page"));
            var ids = new HashSet<String>();
            var expressions = new HashMap<String, JsonNode>();
            for (var c : g.path("cells")) {
                String id = c.path("id").asText();
                ids.add(id);
                if (c.at("/content/kind").asText().equals("formula")) {
                    var expr = c.at("/content/expr");
                    if (stableRanges
                            || (straightTracks && singleTrackRanges(expr))
                            || expr.findValuesAsText("kind").stream().noneMatch("range"::equals))
                        expressions.put(id, expr);
                }
            }
            var setting =
                    new Options(
                            options.version(),
                            options.sliceMm(),
                            Math.min(options.repeatColumns(), g.path("columns").size() - 1),
                            ids.contains(options.contribution()) || "".equals(options.contribution())
                                    ? options.contribution() : null);
            var plan =
                    PaperLayout.sheet(
                            local,
                            values.stream().filter(v -> ids.contains(v.id())).toList(),
                            setting,
                            digest,
                            art);
            int index = 0;
            for (var p : plan.pages()) {
                String label = pageName(name, ++index, occupied);
                var frame =
                        new Frame(
                                label,
                                withPages(plan, List.of()),
                                g.at("/freeze/rows").asInt(),
                                g.at("/freeze/columns").asInt(),
                                plan.pages().size() == 1 ? expressions : Map.of());
                pages.add(
                        new Page(
                                pages.size() + 1,
                                p.segment(),
                                p.slice(),
                                p.widths(),
                                p.lines(),
                                p.header(),
                                p.footer(),
                                p.brought(),
                                p.subtotal(),
                                p.cumulative(),
                                p.reason(),
                                p.overlay(),
                                frame));
                require(pages.size() <= 1000, "PAGE_LIMIT");
            }
        }
        return withPages(pages.getFirst().frame().paper(), pages);
    }
}

package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

class ReleaseQualityTest {
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void rejectsUnlabelledBlocksAndTableHeaders() throws Exception {
        for (String block : new String[] {"{\"title\":\" \"}",
                "{\"kind\":\"table\",\"columns\":[{\"label\":\" \"}]}"}) {
            var doc = mapper.readTree("{\"title\":\"Sales\",\"layout\":{\"blocks\":[" + block + "]}}");
            assertEquals(422, assertThrows(RunProtocol.Problem.class, () -> ReleaseQuality.check(doc)).status);
        }
    }

    @Test
    void checksEverySheetButPreservesNullableDivisionAndLazyBranches() throws Exception {
        var doc = mapper.readTree("""
                {"title":"Sales","policy":{"divisionByZero":"error"},
                 "layout":{"tabs":[{"layout":{"cells":[{"content":{"kind":"formula",
                   "expr":{"kind":"binary","op":"div","left":{"kind":"number","value":"3"},
                     "right":{"kind":"number","value":"-0.00"}}}}]}}]}}
                """);
        assertEquals("FORMULA_ZERO_DIVISOR",
                assertThrows(RunProtocol.Problem.class, () -> ReleaseQuality.check(doc)).getMessage());
        ReleaseQuality.check(mapper.readTree(doc.toString().replace("error", "null")));
        var content = (com.fasterxml.jackson.databind.node.ObjectNode)
                doc.at("/layout/tabs/0/layout/cells/0/content");
        var branch = mapper.createObjectNode().put("kind", "if");
        branch.set("else", content.get("expr"));
        content.set("expr", branch);
        ReleaseQuality.check(doc);
    }

    @Test
    void checksChartCapacityAndRejectsInteractiveOnlyPublication() throws Exception {
        for (var pair : java.util.Map.of("pie", 14, "donut", 14,
                "horizontalBar", 27, "cartesian", 80).entrySet()) {
            var doc = mapper.readTree("""
                    {"title":"Quarter","page":{"requireCharts":true,"paper":{"size":"A4"},"orientation":"landscape"},
                     "datasets":[{"id":"q","source":{"kind":"analysis","query":{"limit":%d}}}],
                     "layout":{"kind":"block","blocks":[{"kind":"chart","id":"plot",
                       "dataset":"q","shape":"%s","legend":true,"heightMm":60}]}}
                    """.formatted(pair.getValue(), pair.getKey()));
            ReleaseQuality.check(doc);
            ((com.fasterxml.jackson.databind.node.ObjectNode) doc.at("/datasets/0/source/query"))
                    .put("limit", pair.getValue() + 1);
            assertEquals(422, assertThrows(RunProtocol.Problem.class,
                    () -> ReleaseQuality.check(doc)).status);
        }
        var grid = mapper.readTree("""
                {"title":"Sales","page":{"requireCharts":true},"layout":{"kind":"cellGrid"},
                "charts":[{"title":"Online","mark":"line"}]}
                """);
        assertThrows(RunProtocol.Problem.class, () -> ReleaseQuality.check(grid));
        ((com.fasterxml.jackson.databind.node.ObjectNode) grid.get("page")).put("requireCharts", false);
        ReleaseQuality.check(grid);
    }

    @Test
    void validatesEachSheetSubtotalAgainstItsOwnLayout() throws Exception {
        var doc = mapper.readTree("""
                {"title":"Totals","layout":{"tabs":[{"page":{"subtotalSource":"amount"},
                 "layout":{"rows":[{"id":"r"}],"cells":[{"id":"amount","row":"r",
                 "content":{"kind":"formula"}}]}}]}}
                """);
        ReleaseQuality.check(doc);
        ((com.fasterxml.jackson.databind.node.ObjectNode) doc.at("/layout/tabs/0/layout"))
                .put("repeatHeaderRows", 1);
        assertThrows(RunProtocol.Problem.class, () -> ReleaseQuality.check(doc));
    }

    @Test
    void rechecksWidthAfterEditingMarginsOrOrientation() throws Exception {
        var doc = mapper.readTree("""
            {"title":"Sales","page":{"paper":{"size":"A4"},"orientation":"portrait",
            "marginMm":{"left":20,"right":20}},
            "datasets":[{"id":"a","source":{"kind":"analysis","query":{"limit":80}}}],
            "layout":{"kind":"block","blocks":[{"kind":"chart","dataset":"a","shape":"cartesian",
            "heightMm":60,"legend":true}]}}
            """);
        ReleaseQuality.check(doc);
        ((com.fasterxml.jackson.databind.node.ObjectNode) doc.at("/page/marginMm")).put("right", 20.01);
        assertEquals("CHART_CAPACITY", assertThrows(RunProtocol.Problem.class,
                () -> ReleaseQuality.check(doc)).getMessage());
        ((com.fasterxml.jackson.databind.node.ObjectNode) doc.at("/page")).put("orientation", "landscape");
        ReleaseQuality.check(doc);
    }
}

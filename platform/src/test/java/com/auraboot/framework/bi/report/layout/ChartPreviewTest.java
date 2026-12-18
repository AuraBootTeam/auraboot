package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class ChartPreviewTest {
    private final ChartPreview.Owner owner = new ChartPreview.Owner(1L, 2L, 3L, "demo");
    private final Cell east = new Cell("chart", List.of("East"), List.of("Q1"), "");
    private final Cell west = new Cell("chart", List.of("West"), List.of("Q1"), "");
    private final ChartPreview.Raster first =
            new ChartPreview.Raster("original", List.of(new GridArtwork.Hit(0, 0, 0, 0, 1, 1)));

    @Test
    void isolatesSessionsAndNeverInvokesPainterOnHit() {
        var start = new ChartPreview(owner, null, null);
        start.render(east, List.of("a", "b"), () -> first);
        start.render(west, List.of("a", "b"), () -> first);
        var previous = start.finish();
        assertEquals(2, previous.drawn());
        var same = new ChartPreview(owner, previous.run(), null);
        assertSame(first, same.render(west, List.of("a", "b"), () -> fail("unexpected redraw")));
        var stats = same.finish();
        assertEquals(1, stats.reused());
        assertEquals(1, stats.removed());
        assertEquals(List.of("West"), stats.instances().getFirst().row());
        var back = new ChartPreview(owner, stats.run(), null);
        back.render(east, List.of("a", "b"), () -> first);
        assertEquals(1, back.finish().drawn());
        for (var other :
                List.of(
                        new ChartPreview.Owner(5L, 2L, 3L, "demo"),
                        new ChartPreview.Owner(1L, 5L, 3L, "demo"),
                        new ChartPreview.Owner(1L, 2L, 5L, "demo"),
                        new ChartPreview.Owner(1L, 2L, 3L, "other"))) {
            var isolated = new ChartPreview(other, previous.run(), null);
            isolated.render(east, List.of("a", "b"), () -> first);
            var result = isolated.finish();
            assertEquals(0, result.reused());
            assertEquals(0, result.removed());
        }
    }

    @Test
    void emptyGroupsAndStylesInvalidateAgainstFreshAuthorizedInputs() throws Exception {
        var mapper = new ObjectMapper();
        var doc =
                mapper.readTree(
                        """
{"layout":{"rows":[{"id":"a"}],"columns":[{"id":"b"},{"id":"c"}],"cells":[{"id":"category","row":"a","column":"b","chart":{}},{"id":"value","row":"a","column":"c"}]}}
""");
        var chart =
                mapper.readTree(
                        """
{"category":"category","series":[{"source":"value","mark":"bar","label":"Actual","axis":"left","color":"#2563eb"}]}
""");
        var category = new Cell("category", east.row(), east.column(), "A");
        var value = new Cell("value", east.row(), east.column(), "12");
        var values = List.of(category, value);
        String previous = null;
        for (int i = 0; i < 6; i++) {
            var authorized =
                    switch (i) {
                        case 0, 1, 5 -> List.<Cell>of();
                        case 4 -> List.of(category);
                        default -> values;
                    };
            var preview = new ChartPreview(owner, previous, null);
            if (i == 3)
                ((com.fasterxml.jackson.databind.node.ObjectNode) chart).put("labels", true);
            var result = new GridArtwork(doc, authorized, preview).paint(chart, east, 2, 3);
            assertEquals(new GridArtwork(doc, authorized).paint(chart, east, 2, 3), result);
            if (i == 4) assertTrue(result.hits().isEmpty());
            var stats = preview.finish();
            assertEquals(i == 1 ? 1 : 0, stats.reused());
            previous = stats.run();
        }
        var empty = new ChartPreview(owner, previous, null).finish();
        assertEquals(1, empty.removed());
        assertEquals(List.of(), empty.instances());
        assertNull(new ChartPreview(owner, "unknown", null).finish());
    }
}

package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class GridArtworkTest {
    private final ObjectMapper mapper = new ObjectMapper();

    private Cell cell(String id, String region, int key, String value) {
        return new Cell(id, List.of(region, key), List.of(), value);
    }

    @Test
    void groupKeysAndMissingValues() throws Exception {
        var doc =
                mapper.readTree(
                        """
{"layout":{"rows":[{"id":"a"}],"columns":[{"id":"b"},{"id":"c"}],"cells":[{"id":"category","row":"a","column":"b","chart":{}},{"id":"value","row":"a","column":"c"}]}}
""");
        var chart =
                mapper.readTree(
                        """
{"category":"category","stack":"percent","series":[{"source":"value","mark":"bar","label":"Actual","axis":"left","color":"#2563eb"}]}
""");
        var art =
                new GridArtwork(
                        doc,
                        List.of(
                                cell("category", "East", 1, "A"),
                                cell("category", "East", 2, "B"),
                                cell("category", "East", 3, "C"),
                                cell("value", "West", 1, "900"),
                                cell("value", "East", 3, "0"),
                                cell("value", "East", 2, "-12")));
        var f = art.paint(chart, new Cell("fig", List.of("East"), List.of(), ""), 3, 4);
        assertEquals(List.of("A", "B", "C"), f.categories());
        assertEquals(Arrays.asList(null, "-12", "0"), f.series().getFirst().values());
        assertEquals(2, f.hits().size());
        assertEquals(264, f.hits().getFirst().h());
        assertTrue(f.png().startsWith("iVBOR"));
        assertTrue(
                art.paint(chart, new Cell("fig", List.of("North"), List.of(), ""), 1, 1)
                        .hits()
                        .isEmpty());
    }

    @Test
    void independentThresholdsSplitStackedAxisHitsAndSkipNulls() throws Exception {
        var doc =
                mapper.readTree(
                        """
{"layout":{"rows":[{"id":"a"}],"columns":[{"id":"b"},{"id":"c"}],"cells":[{"id":"category","row":"a","column":"b","chart":{}},{"id":"value","row":"a","column":"c"}]}}
""");
        var cfg =
                mapper.readTree(
                        """
{"category":"category","stack":"percent","threshold":"200","rightThreshold":"-300","labels":true,"series":[
{"source":"value","mark":"bar","label":"Sales","axis":"left","color":"#2563eb"},
{"source":"value","mark":"bar","label":"Plan","axis":"right","color":"#0d9488"}]}
""");
        var values = new ArrayList<Cell>();
        for (int i = 0; i < 80; i++) {
            values.add(cell("category", "East", i, "East " + i));
            if (i != 3)
                values.add(cell("value", "East", i, i == 2 ? "0" : i % 2 == 0 ? "12" : "-5"));
        }
        var figure =
                new GridArtwork(doc, values)
                        .paint(cfg, new Cell("fig", List.of("East"), List.of(), ""), 5, 4);
        assertEquals(158, figure.hits().size());
        var left = figure.hits().getFirst();
        var right = figure.hits().get(79);
        assertEquals(88, left.h());
        assertEquals(66, right.h());
        assertTrue(left.x() + left.w() <= right.x());
        assertEquals(3, figure.hits().get(2).h());
        assertEquals(4, figure.hits().get(3).index());
        assertEquals("-300", figure.rightThreshold());
        assertTrue(figure.labels());
    }

    @Test
    void labelsStayInBoundsAndYieldToOccupiedSpace() {
        var boxes = new ArrayList<java.awt.Rectangle>();
        for (int i = 0; i < 4; i++) {
            var box = GridArtwork.place(90, 200, 60, true, boxes);
            assertNotNull(box);
            assertTrue(box.x >= 84 && boxes.stream().noneMatch(box::intersects));
            if (i == 0) assertTrue(box.y > 200);
            boxes.add(box);
        }
        assertNull(GridArtwork.place(90, 200, 60, true, boxes));
        assertNull(GridArtwork.place(90, 200, 633, false, boxes));
        assertTrue(GridArtwork.place(710, 348, 64, true, List.of()).getMaxX() <= 716);
    }
}

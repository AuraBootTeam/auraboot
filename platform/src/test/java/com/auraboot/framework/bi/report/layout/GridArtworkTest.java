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
}

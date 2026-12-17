package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.compiler.*;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.util.*;

class RegionLayoutTest {
    final ObjectNode grid = new ObjectMapper().createObjectNode();
    final List<Cell> values = new ArrayList<>();

    RegionLayoutTest() {
        grid.withArray("rows").addObject().put("id", "r");
        for (String c : List.of("a", "b", "c")) {
            grid.withArray("columns").addObject().put("id", c).put("widthMm", 25);
            var node =
                    grid.withArray("cells")
                            .addObject()
                            .put("row", "r")
                            .put("column", c)
                            .put("id", c);
            node.putObject("content").put("kind", "dimension").put("expand", "down");
            node.putObject("scope").putObject("left").put("mode", "auto");
            for (int i = 1; i <= (c.equals("a") ? 5 : 2); i++)
                values.add(new Cell(c, List.of(c + i), List.of(), c + i));
            grid.withArray("regions")
                    .addObject()
                    .put("id", c)
                    .put("firstRow", "r")
                    .put("lastRow", "r")
                    .put("firstColumn", c)
                    .put("lastColumn", c)
                    .put("lanes", c.equals("a") ? 2 : 1)
                    .put("flow", "down");
        }
    }

    List<String> line(GridTracks g, int y) {
        return g.resolve(y).stream().map(v -> v.value().value()).toList();
    }

    @Test
    void partitionsWithRemainders() {
        var g = new GridTracks(grid, values);
        assertEquals(3, g.rows.size());
        assertEquals(List.of("a1", "a4", "b1", "c1"), line(g, 0));
        assertEquals(List.of("a3"), line(g, 2));
        ((ObjectNode) grid.at("/regions/0")).put("flow", "across");
        var h = new GridTracks(grid, values);
        assertEquals(List.of("a1", "a2", "b1", "c1"), line(h, 0));
        assertEquals(List.of("a5"), line(h, 2));
    }

    @Test
    void isolateAutoAndRejectCrossing() {
        var root = grid.deepCopy();
        root.remove("cells");
        var index = new GridIndex(root, grid.path("cells"));
        assertEquals("", index.parent(grid.at("/cells/1"), "left"));
        ((ObjectNode) grid.at("/cells/1/scope/left")).put("mode", "explicit").put("cell", "a");
        assertThrows(ReportCompiler.Failure.class, () -> new GridRegions(grid));
    }

    @Test
    void rejectOverlapsAndStraddlingMerges() {
        ((ObjectNode) grid.at("/regions/1")).put("firstColumn", "a");
        assertThrows(ReportCompiler.Failure.class, () -> new GridRegions(grid));
        ((ObjectNode) grid.at("/regions/1")).put("firstColumn", "b");
        grid.withArray("merges")
                .addObject()
                .put("anchor", "a")
                .put("columnSpan", 2)
                .put("rowSpan", 1);
        assertThrows(ReportCompiler.Failure.class, () -> new GridRegions(grid));
    }
}

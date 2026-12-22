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

    @Test
    void balancesFourTwoLineRecordsAcrossThreeColumns() {
        var lanes = new RecordLanes(0, 0, 1, 4, 3, 2, false);
        var lines = new ArrayList<PaperLayout.Line>();
        for (int i = 0; i < 4; i++) {
            var boxes = new ArrayList<PaperLayout.Box>();
            for (int x = 0; x < (i < 2 ? 3 : 1); x++)
                boxes.add(
                        new PaperLayout.Box(
                                "r" + (i / 2 * 3 + x + 1),
                                List.of(),
                                List.of(),
                                x,
                                1,
                                1,
                                "",
                                null));
            lines.add(new PaperLayout.Line(i, i, i + 1, boxes));
        }
        var locked = new boolean[5];
        lanes.reserve(lines, locked);
        assertArrayEquals(new boolean[] {false, true, false, true, false}, locked);
        lanes.balance(lines, 0, 4);
        for (int i = 0; i < 4; i++) {
            assertEquals(
                    i < 2 ? List.of("r1", "r3", "r4") : List.of("r2"),
                    lines.get(i).boxes().stream().map(PaperLayout.Box::id).toList());
            assertEquals(3 + i % 2, lines.get(i).height());
        }
    }

    @Test
    void downFlowUsesEverySlotExactlyOnceEvenWithFewerRecordsThanLanes() {
        for (int lanes = 2; lanes <= 8; lanes++)
            for (int n = 1; n <= 65; n++) {
                var lengths = new int[lanes];
                for (int k = 0; k < n; k++) {
                    var slot = RecordLanes.down(k, n, lanes);
                    assertEquals(lengths[slot.lane()]++, slot.line());
                }
                for (int l = 0; l < lanes; l++)
                    assertEquals(n / lanes + (l < n % lanes ? 1 : 0), lengths[l]);
            }
    }

    @Test
    void sideBySideRecordBandsGrowIndependentlyAndKeepTheirFooter() {
        grid.withArray("rows").addObject().put("id","sign");
        for (int i = 0; i < 3; i++) {
            String id = List.of("a","b","c").get(i);
            ((ObjectNode) grid.at("/regions/" + i)).put("lanes",2).put("lastRow","sign");
            var cell = grid.withArray("cells").addObject()
                    .put("row","sign").put("column",id).put("id",id+"Sign");
            cell.putObject("content").put("kind","text").put("text",id+"!");
            values.add(new Cell(id+"Sign",List.of(),List.of(),id+"!"));
        }
        var g = new GridTracks(grid, values);
        assertEquals(6,g.rows.size());
        assertEquals(List.of("a1","a4","b1","b2","c1","c2"),line(g,0));
        assertEquals(List.of("a!","a!","b!","b!","c!","c!"),line(g,1));
        assertEquals(List.of("a3"),line(g,4));
        assertEquals(List.of("a!"),line(g,5));
        ((ObjectNode) grid.at("/regions/1")).put("lastRow","r");
        assertThrows(RuntimeException.class, () -> new GridRegions(grid));
    }
}

package com.auraboot.framework.bi.report.layout;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import java.util.List;

class TableGeometryTest {
    private final ObjectMapper mapper = new ObjectMapper();

    @Test void mergesOnlyContiguousSiblingsAndFillsShortPaths() throws Exception {
        var cols = mapper.readTree("""
                [{"label":"Receipt"},
                 {"label":"Jan","headings":["Sales","Actual"]},
                 {"label":"Feb","headings":["Sales","Actual"]},
                 {"label":"Mar","headings":["Budget","Actual"]},
                 {"label":"Apr","headings":["Sales"]}]
                """);
        var tiers = TableGeometry.headings(cols);
        assertEquals(3, tiers.size());
        assertEquals(4, tiers.getFirst().size());
        assertEquals(3, tiers.getFirst().getFirst().rows());
        assertEquals(new TableGeometry.Heading("Actual", 1, 3, 1), tiers.get(1).getFirst());
        assertEquals(new TableGeometry.Heading("Apr", 4, 5, 2), tiers.get(1).getLast());
        assertEquals(3, tiers.getLast().size());
    }

    @Test void sharesExactEdgesAndRespectsActualSize() throws Exception {
        var a = mapper.readTree("""
            {"kind":"table","id":"a","columns":[{"widthMm":37},{},{"widthMm":20}]}
            """);
        var b = mapper.readTree("""
            {"kind":"table","id":"b","columns":[{"widthMm":37},{"widthMm":90}]}
            """);
        var g = new TableGeometry(150, List.of(a, b), false);
        assertEquals(g.edge("a", 1, 3), g.edge("b", 1, 2));
        assertEquals(93, g.width(g.edge("a", 1, 3), g.edge("a", 2, 3)), .001);
        assertEquals(127, g.width(0, g.edge("b", 2, 2)), .001);
        assertThrows(BusinessException.class, () -> new TableGeometry(100, List.of(b), false));
        var fit = new TableGeometry(100, List.of(b), true);
        assertEquals(100, fit.width(0, fit.edge("b", 2, 2)), .001);
    }
}

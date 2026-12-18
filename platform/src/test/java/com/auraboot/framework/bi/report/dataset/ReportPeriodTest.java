package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.*;

class ReportPeriodTest {
    @Test
    void fiscalBoundaries() throws Exception {
        var json = new ObjectMapper();
        var defs =
                json.readTree(
                        """
[{"kind":"dateRange","id":"f","required":true,"readOnly":true,"period":{"unit":"fiscalQuarter","firstMonth":11,"anchor":"2024-01-02"}}]
""");
        assertEquals(
                Map.of("start", LocalDate.of(2023, 11, 1), "end", LocalDate.of(2024, 1, 31)),
                DatasetValues.parameters(defs, Map.of()).get("f"));
        var changed =
                json.readTree(
                        """
{"start":"2024-02-01","end":"2024-04-30"}
""");
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("f", changed)));
        ((ObjectNode) defs.get(0)).put("readOnly", false);
        assertTrue(DatasetValues.parameters(defs, Map.of("f", changed)).containsKey("f"));
        ((ObjectNode) changed).put("end", "2024-03-31");
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("f", changed)));
    }

    @Test
    void multiSelection() throws Exception {
        var json = new ObjectMapper();
        var defs =
                json.readTree(
                        """
[{"kind":"text","multiple":true,"id":"region","input":"user"}]
""");
        var ds =
                json.readTree(
                        """
{"fields":[{"id":"area","type":"string"}],"filters":[{"operator":"in","field":"area","value":{"param":"region"},"missing":"omit"}]}
""");
        var selected =
                DatasetValues.parameters(
                        defs, Map.of("region", json.readTree("[\"East\",\"West\",\"East\"]")));
        assertEquals(List.of("East", "West"), selected.get("region"));
        var predicate = DatasetValues.filters(ds, selected).getFirst();
        assertTrue(predicate.accepts(Map.of("area", "East")));
        assertFalse(predicate.accepts(Map.of("area", "South")));
        assertFalse(
                DatasetValues.filters(ds, Map.of("region", List.of()))
                        .getFirst()
                        .accepts(Map.of("area", "West")));
        assertThrows(
                BusinessException.class,
                () -> DatasetValues.parameters(defs, Map.of("region", json.readTree("[1]"))));
    }
}

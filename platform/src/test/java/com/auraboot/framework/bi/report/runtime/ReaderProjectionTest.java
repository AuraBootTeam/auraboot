package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

class ReaderProjectionTest {
    @Test
    void selectsOnlyDisplayedValuesAndKeepsNulls() {
        var data = ReaderProjection.select(List.of("absent", "amount"),
                Map.of("internal", BigDecimal.TEN, "amount", BigDecimal.ONE));
        assertEquals(List.of("m0", "m1"), List.copyOf(data.keySet()));
        assertNull(data.get("m0"));
        assertEquals(BigDecimal.ONE, data.get("m1"));
    }

    @Test
    void rejectsChangedAxesAndWritableViewsAtPublication() throws Exception {
        var doc = (ObjectNode) new ObjectMapper().readTree("""
                {"readerView":{"rank":0},"datasets":[{}],"parameters":[],
                 "layout":{"blocks":[{"kind":"crossTab","rows":["a"],"columns":["b"],"measures":["v"]}]}}
                """);
        ReaderProjection.validate(doc);
        doc.putObject("fill");
        assertThrows(RunProtocol.Problem.class, () -> ReaderProjection.validate(doc));
        doc.remove("fill");
        doc.putObject("readerView").put("rank", 1);
        assertThrows(RunProtocol.Problem.class, () -> ReaderProjection.validate(doc));
    }
}

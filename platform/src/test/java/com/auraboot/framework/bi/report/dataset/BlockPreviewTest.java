package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.List;

class BlockPreviewTest {
    @Test
    void preservesTupleOrderAndSkipsNonGroupedBlocks() throws Exception {
        var mapper = new ObjectMapper();
        assertEquals(
                List.of("b", "a", "c"),
                BlockFacts.previewAxes(
                        mapper.readTree(
                                """
                                {"kind":"crossTab","rows":["b","a"],"columns":["c"]}
                                """)));
        assertEquals(
                List.of("a", "b"),
                BlockFacts.previewAxes(
                        mapper.readTree(
                                """
                                {"kind":"groupedTable","groups":[{"field":"a"},{"field":"b"}]}
                                """)));
        assertEquals(
                List.of("c"),
                BlockFacts.previewAxes(
                        mapper.readTree("""
                                {"kind":"chart","category":"c"}
                                """)));
        assertEquals(List.of(), BlockFacts.previewAxes(mapper.createObjectNode()));
    }
}

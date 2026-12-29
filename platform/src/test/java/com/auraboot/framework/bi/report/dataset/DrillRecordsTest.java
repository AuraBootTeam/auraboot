package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.util.*;
import org.junit.jupiter.api.Test;

class DrillRecordsTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void matchesFullPathAndExactRange() {
        var levels = List.of("region", "store");
        var row = Map.<String, Object>of("region", "West", "store", "", "value", new BigDecimal("2.01"));
        var path = json.createArrayNode().add("West").add("");
        assertTrue(DrillRecords.matches(row, levels, path, "value", BigDecimal.ONE, new BigDecimal("2.01")));
        assertFalse(DrillRecords.matches(row, levels, path, "value", null, new BigDecimal("2.00")));
        assertFalse(DrillRecords.matches(row, levels, json.createArrayNode().add("East"), "value", null, null));
        assertFalse(DrillRecords.matches(row, levels, json.createArrayNode().add("West").addNull(), "value", null, null));
    }

    @Test
    void rejectsInventedChartAndMixedSelectorsBeforeReading() {
        var input = json.createObjectNode().put("chart", "unknown");
        input.putArray("path");
        var doc = json.createObjectNode();
        assertThrows(Problem.class, () -> DrillRecords.page(doc, null, input, 1, null, null));
        input.put("sheet", 0);
        assertThrows(Problem.class, () -> DrillRecords.page(doc, null, input, 1, null, null));
    }
}

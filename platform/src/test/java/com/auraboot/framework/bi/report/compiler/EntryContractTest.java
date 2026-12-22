package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

class EntryContractTest {
    @Test
    void bothModesRejectForwardReferencesAndInvalidTypes() throws Exception {
        for (var mode : java.util.List.of("block", "cellgrid")) {
            try (var in = getClass().getResourceAsStream("/report/v2.1/charts." + mode + ".json")) {
                var doc = (ObjectNode) JSON.readTree(in);
                var ds = (com.fasterxml.jackson.databind.node.ArrayNode) doc.get("datasets");
                var other = (ObjectNode) ds.get(0).deepCopy();
                other.put("id", "other");
                ds.add(other);
                var areas = doc.putObject("fill").put("review", false).putArray("tables");
                areas.addObject()
                        .put("title", "Items")
                        .put("dataset", "main")
                        .put("single", false)
                        .putArray("columns")
                        .addObject()
                        .put("field", "e2et_order_amount")
                        .put("required", true);
                var col =
                        areas.addObject()
                                .put("title", "Totals")
                                .put("dataset", "other")
                                .put("single", true)
                                .putArray("columns")
                                .addObject()
                                .put("field", "e2et_order_amount")
                                .put("required", true);
                var link =
                        col.putObject("region")
                                .put("dataset", "main")
                                .put("field", "e2et_order_amount")
                                .put("mode", "sum");
                compile(doc);
                link.put("mode", "broadcast");
                assertEquals(
                        "ENTRY_REGION_TYPE",
                        assertThrows(Failure.class, () -> compile(doc)).getMessage());
                link.put("mode", "row").put("dataset", "other");
                assertEquals(
                        "ENTRY_REGION",
                        assertThrows(Failure.class, () -> compile(doc)).getMessage());
                link.put("dataset", "main").put("field", "e2et_order_title");
                assertEquals(
                        "ENTRY_REGION",
                        assertThrows(Failure.class, () -> compile(doc)).getMessage());
                link.put("field", "e2et_order_amount");
                col.put("initial", "1");
                assertEquals(
                        "ENTRY_REGION",
                        assertThrows(Failure.class, () -> compile(doc)).getMessage());
            }
        }
    }
}

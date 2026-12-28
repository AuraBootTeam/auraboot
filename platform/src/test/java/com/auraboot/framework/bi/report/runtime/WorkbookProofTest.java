package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.ReportInstances;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

import java.util.List;

class WorkbookProofTest {
    private ObjectNode book() throws Exception {
        return (ObjectNode)
                new ObjectMapper()
                        .readTree(
                                """
                {"page":{},"datasets":[{"id":"ds","fields":[{"id":"amount","type":"decimal"}]}],
                 "measures":[{"id":"m","dataset":"ds","kind":"aggregate","op":"sum","field":"amount"}],
                 "layout":{"sheet":{"name":"Budget"},"dataset":"ds","rows":[{"id":"r"}],
                  "columns":[{"id":"title"},{"id":"c"}],"cells":[{"id":"header","column":"title","row":"r","content":{"kind":"text","text":"amount"}},{"row":"r","column":"c","id":"a",
                  "content":{"kind":"measure","measure":"m"}}],"repeatHeaderRows":1,"merges":[]},
                 "workbookProof":{"omissions":[],"sheets":[{"name":"Budget","dataset":"ds",
                  "page":{},"headers":1,"breaks":[],"merges":[],"checks":[{"id":"header","ref":"A1","content":{"kind":"text","text":"amount"}},{"id":"a","ref":"B1",
                  "field":"amount","fieldType":"decimal","locked":true,"original":"9007199254740993.00",
                  "content":{"kind":"measure","measure":"m"}}]}]}}
                """);
    }

    @Test
    void requiresExactlyOneFreshExactValue() throws Exception {
        var doc = book();
        var ok = new ReportInstances.Cell("a", List.of(), List.of(), "9007199254740993");
        var bad = new ReportInstances.Cell("a", List.of(), List.of(), "9007199254740992.99");
        WorkbookProof.check(doc, () -> List.of(ok));
        for (var result : List.of(List.of(ok, ok), List.of(bad), List.<ReportInstances.Cell>of()))
            assertEquals(
                    "WORKBOOK_VALUE",
                    assertThrows(
                                    RunProtocol.Problem.class,
                                    () -> WorkbookProof.check(doc, () -> result))
                            .getMessage());
        ((ObjectNode) doc.at("/workbookProof/sheets/0/checks/1")).remove("locked");
        WorkbookProof.check(doc, () -> fail("unexpected read"));
    }

    @Test
    void rejectsDriftBeforeReading() throws Exception {
        for (var edit :
                List.of(
                        "/page",
                        "/layout/rows/0",
                        "/measures/0",
                        "/datasets/0/fields/0",
                        "/layout/cells/0",
                        "/layout/cells/0/content")) {
            var doc = book();
            var target = (ObjectNode) doc.at(edit);
            target.put("breakAfter", true)
                    .put("op", "count")
                    .put("type", "integer")
                    .put("chart", true);
            assertEquals(
                    422,
                    assertThrows(
                                    RunProtocol.Problem.class,
                                    () -> WorkbookProof.check(doc, () -> fail("unexpected read")))
                            .status);
        }
        var doc = book();
        ((ObjectNode) doc.path("workbookProof")).putArray("omissions").add("Budget!A1 · chart");
        assertEquals(
                "WORKBOOK_OUTPUT",
                assertThrows(RunProtocol.Problem.class, () -> WorkbookProof.check(doc, List::of))
                        .getMessage());
    }
}

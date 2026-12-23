package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.EntryRows.*;
import static com.auraboot.framework.bi.report.runtime.ReportEntries.transition;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class EntryRowsTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void chainedRegionsUseCanonicalRowsAndRejectMissingPeers() throws Exception {
        var form =
                describe(
                        json.readTree(
                                """
            {"datasets":[
            {"id":"a","fields":[{"id":"amount","type":"decimal"}]},
            {"id":"b","fields":[{"id":"sum","type":"decimal"},{"id":"count","type":"integer"}]},
            {"id":"c","fields":[{"id":"total","type":"decimal"},{"id":"n","type":"integer"}]}],
            "fill":{"tables":[
            {"dataset":"a","columns":[{"field":"amount"}]},
            {"dataset":"b","single":true,"columns":[
              {"field":"sum","region":{"mode":"sum","dataset":"a","field":"amount"}},
              {"field":"count","region":{"mode":"count","dataset":"a","field":"amount"}}]},
            {"dataset":"c","columns":[
              {"field":"total","region":{"mode":"broadcast","dataset":"b","field":"sum"}},
              {"field":"n","region":{"mode":"row","dataset":"b","field":"count"}}]}]}}
            """));
        var rows = new HashMap<String, List<Row>>();
        rows.put(
                "a",
                List.of(
                        new Row("x", Map.of("amount", "0.1")),
                        new Row("y", Map.of("amount", "0.2")),
                        new Row("z", Map.of())));
        rows.put("b", List.of(new Row("s", Map.of("sum", "999"))));
        rows.put("c", List.of(new Row("t", Map.of("n", 100))));
        var values = validate(form, rows, false).get("c").getFirst().values();
        assertEquals(new BigDecimal("0.3"), values.get("total"));
        assertEquals(2L, values.get("n"));
        rows.put("c", List.of(new Row("t", Map.of()), new Row("u", Map.of())));
        assertEquals(
                "ROW_COUNT/3/1/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form, rows, false))
                        .getMessage());
    }

    private Form form() throws Exception {
        return describe(
                json.readTree(
                        """
  {"datasets":[{"id":"master","fields":[{"id":"code","type":"string"}]},
    {"id":"detail","fields":[{"id":"ref","type":"string"},{"id":"qty","type":"integer"},{"id":"price","type":"decimal"},{"id":"subtotal","type":"decimal"}]}],
  "fill":{"tables":[{"dataset":"master","single":true,"columns":[{"field":"code","required":true}]},
  {"dataset":"detail","link":{"master":"code","detail":"ref"},"unique":"qty",
   "columns":[{"field":"ref"},{"field":"qty","minimum":1},{"field":"price","initial":"1.25"},
   {"field":"subtotal","formula":{"op":"multiply","left":"price","right":"qty"}}]}]}}
"""));
    }

    private Map<String, List<Row>> input(String qty) {
        return Map.of(
                "master",
                List.of(new Row("m", Map.of("code", "C1"))),
                "detail",
                List.of(new Row("d", Map.of("qty", qty, "ref", "wrong", "subtotal", "999"))));
    }

    @Test
    void replaceUntrustedLinkAndCalculation() throws Exception {
        var row = validate(form(), input("3"), false).get("detail").getFirst();
        assertEquals("C1", row.values().get("ref"));
        assertEquals(new BigDecimal("3.75"), row.values().get("subtotal"));
    }

    @Test
    void draftsCanBeIncompleteButPostingLocatesTheField() throws Exception {
        assertDoesNotThrow(() -> validate(form(), input("0"), true));
        assertEquals(
                "RANGE/2/1/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form(), input("0"), false))
                        .getMessage());
        assertEquals(
                "TYPE/2/1/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form(), input("3.1"), false))
                        .getMessage());
    }

    @Test
    void duplicatesAndZeroDenominatorAreRejected() throws Exception {
        var data = new HashMap<>(input("3"));
        data.put(
                "detail",
                List.of(data.get("detail").getFirst(), new Row("y", Map.of("qty", "3.0"))));
        assertEquals(
                "DUPLICATE/2/2/2",
                assertThrows(RunProtocol.Problem.class, () -> validate(form(), data, false))
                        .getMessage());
        var expr = json.readTree("{\"op\":\"divide\",\"left\":\"x\",\"right\":\"y\"}");
        assertThrows(
                RunProtocol.Problem.class, () -> calculate(expr, Map.of("x", 1, "y", 0), "/1/1/1"));
    }

    @Test
    void cannotSkipReviewOrReviseAfterPostingWithoutReopening() {
        assertEquals("DRAFT", transition("PENDING", "RECOVER", true));
        assertThrows(RunProtocol.Problem.class, () -> transition("APPROVED", "RECOVER", true));
        assertThrows(RunProtocol.Problem.class, () -> transition("PENDING", "RECOVER", false));
        assertEquals("PENDING", transition("DRAFT", "SUBMIT", true));
        assertEquals("POSTED", transition("NEW", "SUBMIT", false));
        assertThrows(RunProtocol.Problem.class, () -> transition("PENDING", "POST", true));
        assertThrows(RunProtocol.Problem.class, () -> transition("POSTED", "SUBMIT", true));
    }

    @Test
    void projectedEntryLayoutKeepsMergedInputsAndExcludesExpressions() throws Exception {
        var template =
                describe(
                                json.readTree(
                                        """
{"fill":{"tables":[{"columns":[{"field":"amount","cell":"a"}]}]},
"layout":{"columns":[{"id":"x","widthMm":24},{"id":"y","widthMm":30}],
"rows":[{"id":"r","heightMm":8},{"id":"t","heightMm":9}],
"cells":[{"id":"a","row":"r","column":"x","content":{"kind":"formula","expr":"private"}},
{"id":"b","row":"t","column":"x","content":{"kind":"text","text":"Budget"}},
{"id":"c","row":"t","column":"y","content":{"kind":"text","text":"private"},"rules":[{}]}],
"merges":[{"anchor":"a","rowSpan":1,"columnSpan":2}]}}
"""))
                        .sheets()
                        .getFirst();
        assertEquals(List.of(24d, 30d), template.widths());
        assertEquals(2, template.slots().size());
        assertEquals(2, template.slots().getFirst().columns());
        assertEquals("Budget", template.slots().getLast().caption());
        assertFalse(json.writeValueAsString(template).contains("private"));
    }

    @Test
    void onlyStructuredBoundFieldsRefineBusinessFailure() {
        var fields = new LinkedHashSet<>(List.of("amount", "active"));
        var info = com.auraboot.framework.meta.dto.ValidationResult.builder()
                .extraInfo(Map.of("fieldCode", "active")).build();
        var cause = new com.auraboot.framework.meta.exception.ValidationException("hidden", info);
        assertEquals("ENTRY_BUSINESS/1/3/2", ReportEntries.businessFailure(
                new RuntimeException(cause), 1, 3, fields).getMessage());
        assertEquals("ENTRY_BUSINESS/1/3", ReportEntries.businessFailure(
                cause, 1, 3, Set.of("amount")).getMessage());
        assertEquals("ENTRY_BUSINESS/1/3", ReportEntries.businessFailure(
                new RuntimeException("amount: hidden"), 1, 3, fields).getMessage());
    }

    @Test
    void localizesBooleanInputsAndCountsFalseWithoutTrustingPostedTotals() throws Exception {
        var form = describe(json.readTree("""
          {"datasets":[{"id":"a","fields":[{"id":"active","type":"boolean"}]},
            {"id":"b","fields":[{"id":"n","type":"integer"}]}],
            "fill":{"tables":[{"dataset":"a","columns":[{"field":"active"}]},
            {"dataset":"b","columns":[{"field":"n","region":{"mode":"count","dataset":"a","field":"active"}}]}]}}
          """));
        var data = new HashMap<String,List<Row>>();
        data.put("a", List.of(new Row("x",Map.of("active","否")),
                new Row("y", Map.of("active"," Yes ")), new Row("z",Map.of("active"," "))));
        data.put("b", List.of(new Row("x",Map.of("n",99))));
        for (boolean draft : List.of(true,false)) {
            var result = validate(form,data,draft);
            assertEquals(false,result.get("a").getFirst().values().get("active"));
            assertEquals(true,result.get("a").get(1).values().get("active"));
            assertEquals(2L,result.get("b").getFirst().values().get("n"));
        }
        data.put("a",List.of(new Row("x",Map.of("active","maybe"))));
        assertEquals("BOOLEAN/1/1/1",assertThrows(RunProtocol.Problem.class,
                () -> validate(form,data,false)).getMessage());
        data.put("a",List.of(new Row("x",Map.of()),new Row("x",Map.of())));
        assertEquals("ENTRY_KEYS/1/2",assertThrows(RunProtocol.Problem.class,
                () -> validate(form,data,false)).getMessage());
    }

    @Test
    void vocabularyDoesNotMutatePublishedDefinitionAndOnlyCodesAreAccepted() throws Exception {
        var doc = json.readTree("""
            {"datasets":[{"id":"a","fields":[{"id":"status","type":"string"}]}],
             "fill":{"tables":[{"dataset":"a","columns":[{"field":"status","required":true}]}]}}
            """);
        var form = describe(doc);
        ((com.fasterxml.jackson.databind.node.ObjectNode) form.config().at("/tables/0/columns/0"))
                .putArray("choices").add("draft");
        ((com.fasterxml.jackson.databind.node.ObjectNode) form.fields().get("a").get("status"))
                .putObject("labels").put("en-US", "Status");
        assertFalse(doc.at("/datasets/0/fields/0").has("labels"));
        assertFalse(doc.at("/fill/tables/0/columns/0").has("choices"));
        var accepted = validate(form, Map.of("a", List.of(new Row("r", Map.of("status", "draft")))), false);
        assertEquals("draft", accepted.get("a").getFirst().values().get("status"));
        for (String raw : List.of("Draft", "草稿", "disabled")) {
            var error = assertThrows(RunProtocol.Problem.class, () ->
                    validate(form, Map.of("a", List.of(new Row("r", Map.of("status", raw)))), false));
            assertEquals("CHOICE/1/1/1", error.getMessage());
        }
    }
}

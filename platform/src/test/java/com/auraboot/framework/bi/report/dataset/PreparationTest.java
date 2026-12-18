package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.dataset.Preparation.Table;
import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class PreparationTest {
    final ObjectMapper json = new ObjectMapper();

    JsonNode field(String id, String type) {
        return json.createObjectNode()
                .put("id", id)
                .put("label", id)
                .put("type", type)
                .put("nullable", false);
    }

    final List<JsonNode> fields =
            List.of(field("region", "string"), field("sku", "string"), field("amount", "decimal"));
    final Table base =
            new Table(
                    fields,
                    List.of("region", "sku"),
                    List.of(
                            Map.of("region", " n ", "sku", "A", "amount", 1),
                            Map.of("region", "N", "sku", "B", "amount", 3),
                            Map.of("region", "S", "sku", "A", "amount", 5)));
    final String clean =
            """
            {"kind":"clean","op":"trim","field":"region"},
            {"kind":"clean","op":"upper","field":"region"}
            """;
    final String pivot =
            """
{"kind":"pivot","keys":["region"],"field":"amount","op":"sum","axis":"sku","columns":[{"id":"a","value":"A"},{"id":"b","value":"B"}]}
""";
    final String append =
            """
{"kind":"append","dataset":"other","mapping":{"region":"region","amount":"amount","sku":"sku"}}
""";

    Preparation.Result run(String spec, boolean preview) throws Exception {
        List<JsonNode> steps = json.readerForListOf(JsonNode.class).readValue("[" + spec + "]");
        return Preparation.run(
                base, Map.of("other", base), steps, json.createObjectNode(), preview);
    }

    @Test
    void fusesWithoutLeakingLaterChangesIntoSamples() throws Exception {
        var spec =
                clean
                        + """
,{"kind":"calculate","id":"price","label":"net","expr":{"kind":"binary","op":"mul","left":{"kind":"measure","measure":"amount"},"right":{"kind":"number","value":"2"}}},
{"kind":"filter","op":"ge","field":"price","value":"6"}
""";
        var check = run(spec, true);
        assertEquals(5, check.stages().size());
        assertEquals("n", check.stages().get(1).sample().getFirst().get("region"));
        assertEquals("N", check.stages().get(2).sample().getFirst().get("region"));
        assertFalse(check.stages().get(2).sample().getFirst().containsKey("price"));
        assertEquals(1, check.stages().getLast().pass());
        assertEquals(2, check.table().rows().size());
        assertEquals(new BigDecimal("6"), check.table().rows().getFirst().get("price"));
        var execution = run(spec, false);
        assertTrue(execution.stages().isEmpty());
        assertEquals(check.table(), execution.table());
    }

    @Test
    void pivotRoundTripKeepsSparseKeys() throws Exception {
        var result =
                run(
                        clean
                                + ","
                                + pivot
                                + """
,{"kind":"unpivot","columns":["a","b"],"axis":"category","label":"value","id":"amount","dropNull":true}
""",
                        true);
        assertEquals(3, result.stages().getLast().pass());
        assertEquals(List.of("region", "category"), result.table().grain());
        assertEquals(3, result.table().rows().size());
        assertEquals(new BigDecimal(3), result.table().rows().get(1).get("amount"));
        assertNull(result.stages().get(3).sample().getLast().get("b"));
    }

    @Test
    void refusesNewCategoriesAndMissingColumns() throws Exception {
        var failure =
                assertThrows(
                        Problem.class,
                        () -> run(clean + "," + pivot.replace("\"B\"", "\"C\""), true));
        assertEquals("PREP_3_CATEGORY", failure.getMessage());
        assertThrows(
                Problem.class,
                () -> run(append.replace("\"amount\":\"amount\"", "\"amount\":\"sku\""), true));
    }

    @Test
    void duplicateAppendNeedsAnExplicitPolicy() throws Exception {
        assertEquals(
                "PREP_1_GRAIN", assertThrows(Problem.class, () -> run(append, true)).getMessage());
        assertEquals(
                3,
                run(append + ",{\"kind\":\"dedupe\",\"keys\":[\"region\",\"sku\"]}", true)
                        .table()
                        .rows()
                        .size());
    }

    @Test
    void groupedAverageCountsRawContributions() throws Exception {
        var check =
                run(
                        append
                                + ","
                                + clean
                                + """
,{"kind":"group","keys":["region"],"metrics":[{"id":"mean","label":"avg","field":"amount","op":"avg"},{"id":"units","label":"distinct","field":"sku","op":"distinct"}]}
""",
                        true);
        assertEquals(2, check.table().rows().size());
        var first = check.table().rows().getFirst();
        assertEquals(new BigDecimal(2), first.get("mean"));
        assertEquals(new BigDecimal(2), first.get("units"));
        var total = new SharedRow.Part("avg");
        for (var r : check.table().rows()) total.merge(((SharedRow) r).parts.get("mean"));
        assertEquals(new BigDecimal(3), total.value());
    }

    @Test
    void rejectsUnknownOperationsAndNonRowExpressions() {
        assertThrows(Problem.class, () -> run("{\"kind\":\"sql\"}", true));
        assertThrows(
                Problem.class,
                () ->
                        run(
                                """
                                {"kind":"calculate","id":"x","label":"x","expr":{"kind":"cell"}}
                                """,
                                true));
        assertThrows(
                Problem.class,
                () ->
                        run(
                                """
{"kind":"calculate","id":"x","label":"x","expr":{"kind":"measure","measure":"future"}}
""",
                                true));
    }

    @Test
    void capsWorkBeforeExpansion() {
        var table =
                new Table(
                        fields,
                        List.of("region"),
                        Collections.nCopies(26000, base.rows().getFirst()));
        var op =
                json.createObjectNode()
                        .put("kind", "unpivot")
                        .put("axis", "type")
                        .put("id", "v")
                        .put("label", "v");
        op.putArray("columns").add("sku").add("amount");
        var wide =
                new Table(
                        List.of(fields.getFirst(), fields.get(1), field("amount", "string")),
                        table.grain(),
                        table.rows());
        assertEquals(
                413,
                assertThrows(
                                Problem.class,
                                () ->
                                        Preparation.run(
                                                wide,
                                                Map.of(),
                                                List.of(op),
                                                json.createObjectNode(),
                                                true))
                        .status);
    }

    @Test
    void prefixKeepsDuplicateKeysForInspectionButCannotBePublished() throws Exception {
        List<JsonNode> ops =
                List.of(json.readTree(append), json.readTree(pivot.replace("\"B\"", "\"X\"")));
        var sources = Map.of("other", base);
        var partial = Preparation.prefix(base, sources, ops, json.createObjectNode(), 1);
        assertEquals(6, partial.table().rows().size());
        assertThrows(
                Problem.class,
                () -> Preparation.prefix(base, sources, ops, json.createObjectNode(), 3));
        assertThrows(
                Problem.class,
                () -> Preparation.run(base, sources, ops, json.createObjectNode(), false));
        assertThrows(
                Problem.class,
                () ->
                        Preparation.run(
                                base, sources, ops.subList(0, 1), json.createObjectNode(), false));
    }

    @Test
    void rejectsMalformedDraftBeforeRenderingIt() {
        var step = json.createObjectNode().put("kind", "calculate");
        assertThrows(Problem.class, () -> Preparation.validateSteps(List.of(step)));
        step.putObject("expr").put("kind", "cell");
        assertThrows(Problem.class, () -> Preparation.validateSteps(List.of(step)));
    }
}

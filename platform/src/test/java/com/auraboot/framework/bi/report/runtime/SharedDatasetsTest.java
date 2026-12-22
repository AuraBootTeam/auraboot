package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.SharedDatasets.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.Test;

import java.util.*;

class SharedDatasetsTest {
    final ObjectMapper json = new ObjectMapper();
    final List<String> issues = new ArrayList<>();
    final List<Map<String, Object>> master =
            List.of(Map.of("customer", "A"), Map.of("customer", "B"));
    final List<Map<String, Object>> detail =
            List.of(Map.of("owner", "A"), Map.of("owner", "A"), Map.of("owner", "C"));
    final List<Key> keys = List.of(new Key("customer", "owner"));

    JsonNode dataset(String field, String type) {
        var ds = json.createObjectNode();
        ds.putArray("fields").addObject().put("id", field).put("type", type).put("nullable", false);
        return ds;
    }

    @Test
    void signedResidualsConserveSourceAmount() {
        for (var text : List.of("0.01", "-0.01", "10", "-100.002", "13.0012")) {
            var n = new java.math.BigDecimal(text);
            var sum = java.math.BigDecimal.ZERO;
            for (int i = 0; i < 3; i++) sum = sum.add(share(n, 3, i));
            assertEquals(0, n.compareTo(sum));
        }
        assertEquals("3.34", share(java.math.BigDecimal.TEN, 3, 0).toPlainString());
        assertEquals("3.33", share(java.math.BigDecimal.TEN, 3, 1).toPlainString());
    }

    Quality check(boolean unique, boolean reject) {
        return inspect(
                new Join("sales", keys, unique, reject, true),
                master,
                detail,
                dataset("customer", "string"),
                dataset("owner", "string"),
                issues);
    }

    @Test
    void computesQualityBeforeJoining() {
        assertEquals(new Quality("sales", 3, 1, 1, 1, 1, "1:N"), check(false, false));
        assertTrue(issues.isEmpty());
    }

    @Test
    void rejectsCardinalityAndOrphansIndependently() {
        check(true, true);
        assertEquals(List.of("sales/CARDINALITY", "sales/ORPHAN_DETAIL"), issues);
    }

    @Test
    void duplicateMasterNeverMultipliesFacts() {
        inspect(
                new Join("sales", keys, false, false, false),
                List.of(master.get(0), master.get(0)),
                detail,
                dataset("customer", "string"),
                dataset("owner", "string"),
                issues);
        assertEquals(List.of("MASTER_DUPLICATE"), issues);
    }

    @Test
    void rejectsTypeCoercion() {
        var e =
                assertThrows(
                        RunProtocol.Problem.class,
                        () ->
                                inspect(
                                        new Join("sales", keys, false, false, false),
                                        master,
                                        detail,
                                        dataset("customer", "string"),
                                        dataset("owner", "integer"),
                                        issues));
        assertEquals("JOIN_TYPE", e.getMessage());
    }

    @Test
    void rejectsAmbiguousKeys() {
        assertThrows(
                RunProtocol.Problem.class,
                () ->
                        inspect(
                                new Join(
                                        "sales",
                                        List.of(keys.get(0), keys.get(0)),
                                        false,
                                        true,
                                        true),
                                master,
                                detail,
                                dataset("customer", "string"),
                                dataset("owner", "string"),
                                issues));
    }

    @Test
    void compositeTupleHasNoDelimiterCollisions() {
        var fields = List.of("a", "b");
        assertNotEquals(
                tuple(Map.of("a", "a-b", "b", "c"), fields),
                tuple(Map.of("a", "a", "b", "b-c"), fields));
        assertThrows(RunProtocol.Problem.class, () -> tuple(Map.of("a", "a"), fields));
    }

    @Test
    void preventsRecursiveAndBatchBindings() throws Exception {
        for (String kind : List.of("shared", "dataset", "aggregate")) {
            var doc =
                    json.readTree(
                            "{\"layout\":{\"kind\":\"block\"},\"datasets\":[{\"source\":{\"kind\":\""
                                    + kind
                                    + "\"}}]}");
            assertEquals(
                    "DATASET_NESTING",
                    assertThrows(
                                    RunProtocol.Problem.class,
                                    () -> validate(new Recipe(doc, List.of())))
                            .getMessage());
        }
    }

    @Test
    void ordersReversedEdgesAndRejectsCyclesOrTwoParents() throws Exception {
        var doc =
                json.readTree(
                        """
                        {"datasets":[{"id":"a"},{"id":"b"},{"id":"c"}]}
                        """);
        var b = new Join("b", keys, false, false, true, "a");
        var c = new Join("c", keys, false, false, true, "b");
        assertEquals(List.of(b, c), order(new Recipe(doc, List.of(c, b))));
        assertThrows(RunProtocol.Problem.class, () -> order(new Recipe(doc, List.of(b, b))));
        assertThrows(
                RunProtocol.Problem.class,
                () ->
                        order(
                                new Recipe(
                                        doc,
                                        List.of(c, new Join("b", keys, false, false, true, "c")))));
    }
}

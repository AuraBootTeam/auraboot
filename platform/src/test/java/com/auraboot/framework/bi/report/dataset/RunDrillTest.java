package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class RunDrillTest {
    private final ObjectMapper mapper = new ObjectMapper();
    private final SemanticDrill engine = mock(SemanticDrill.class);
    private final RunDrill drill = new RunDrill(engine);
    private static final String DOC =
            """
{"datasets":[{"id":"orders","source":{"kind":"semantic","modelCode":"sales","version":"2"},
  "grain":["region","seller","private"],
  "fields":[{"id":"region","label":"Area","type":"string"},{"id":"seller","label":"Agent","type":"string"},{"id":"private","type":"string"}],
  "filters":[{"field":"region","operator":"eq","value":{"kind":"param","param":"scope"}},
  {"field":"seller","operator":"ge","value":{"kind":"literal","value":"B"}}]}],
 "parameters":[{"id":"scope","required":true,"kind":"text"}],
 "measures":[{"kind":"metric","id":"value","label":"Sales","metricCode":"net","version":"1","dataset":"orders"},
  {"kind":"metric","id":"cost","label":"Cost","dataset":"orders"}],
 "layout":{"blocks":[{"dataset":"orders","kind":"groupedTable","measures":["value"],"groups":[{"field":"region"},{"field":"seller"}]}]}}
""";

    @Test
    void scopeIsIndependentOfViewerFiltersAndSourceDefinitionsStayPrivate() throws Exception {
        var doc = mapper.readTree(DOC);
        assertEquals(List.of(new RunDrill.RunMetric("value", "Sales")), drill.catalog(doc));
        when(engine.aggregate(any(), any(), any()))
                .thenAnswer(
                        call -> {
                            assertEquals(
                                    new SemanticDrill.DrillRequest(
                                            "sales", "2", "net", "1", Map.of(), "seller"),
                                    call.getArgument(0, SemanticDrill.DrillRequest.class));
                            assertEquals(Set.of("seller"), call.getArgument(1, Set.class));
                            List<com.auraboot.framework.meta.dto.AggregateQueryRequest.FilterConfig>
                                    predicates = call.getArgument(2);
                            assertEquals(2, predicates.size());
                            assertEquals("West", predicates.getFirst().getValue());
                            assertEquals("gte", predicates.getLast().getOperator());
                            return new SemanticDrill.DrillResult(
                                    "internal",
                                    Map.of(),
                                    Map.of(),
                                    List.of(),
                                    false,
                                    List.of("seller"),
                                    false,
                                    "seller",
                                    "30",
                                    List.of());
                        });
        var data =
                drill.query(
                        doc,
                        Map.of("scope", mapper.valueToTree("West")),
                        new RunDrill.RunDrillQuery("value", "seller", Map.of()));
        assertEquals(Map.of("seller", "Agent"), data.labels());
        assertFalse(mapper.writeValueAsString(data).contains("internal"));
    }

    @Test
    void hiddenMeasureIsNotQueryable() throws Exception {
        assertThrows(
                Problem.class,
                () ->
                        drill.query(
                                mapper.readTree(DOC),
                                Map.of(),
                                new RunDrill.RunDrillQuery("cost", null, Map.of())));
        verifyNoInteractions(engine);
    }

    @Test
    void gridUsesDirectBindingsAndDatasetIdentity() throws Exception {
        var doc = (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(DOC);
        var layout = doc.putObject("layout");
        layout.put("dataset", "other");
        layout.putArray("cells")
                .addObject()
                .putObject("content")
                .put("kind", "measure")
                .put("measure", "value");
        assertTrue(drill.catalog(doc).isEmpty());
        layout.put("dataset", "orders");
        assertEquals(List.of(new RunDrill.RunMetric("value", "Sales")), drill.catalog(doc));
    }

    @Test
    void blockProjectionQueriesAreDeduplicatedAcrossViews() throws Exception {
        var blocks =
                List.of(
                        mapper.readTree(
                                """
{"dataset":"a","kind":"groupedTable","groups":[{"field":"region"},{"field":"seller"}]}
"""),
                        mapper.readTree(
                                """
{"dataset":"a","kind":"crossTab","rows":["region"],"columns":["seller"]}
"""),
                        mapper.readTree(
                                """
                                {"dataset":"b","kind":"chart","category":"other"}
                                """));
        assertEquals(
                Set.of(List.of("region"), List.of("seller")),
                BlockFacts.projections(blocks, "a", List.of("region", "seller")).requested());
        assertEquals(
                3,
                BlockFacts.projections(blocks, "a", List.of("region", "seller", "batch"))
                        .requested()
                        .size());
    }

    @Test
    void requestedGroupsMustExactlyCoverLeafKeys() {
        var fields = List.of("region");
        var levels = new SemanticLevels(List.of(fields), List.of("region", "seller"));
        var keys = Set.of(List.<Object>of("R1"));
        assertThrows(
                com.auraboot.framework.exception.BusinessException.class,
                () -> levels.resolve(fields, keys));
        levels.bind(fields, Map.of(List.of("R2"), Map.of()));
        assertThrows(
                com.auraboot.framework.exception.BusinessException.class,
                () -> levels.resolve(fields, keys));
        assertNull(levels.resolve(List.of("region", "seller"), keys));
    }

    private static final String CROSS =
            """
{"datasets":[
 {"id":"sales","source":{"kind":"semantic","modelCode":"revenue","version":"1"},"grain":["region","seller"],"fields":[{"id":"region","label":"Area"},{"id":"seller","label":"Agent"}]},
 {"id":"fees","source":{"kind":"semantic","modelCode":"costs","version":"2"},"grain":["area","channel"],"fields":[{"id":"area"},{"id":"channel"}],
 "filters":[{"field":"channel","operator":"eq","value":{"kind":"literal","value":"web"}}]}],
 "measures":[
 {"kind":"derived","id":"rate","label":"Margin","dataset":"sales","expr":{"kind":"binary","op":"div","left":{"kind":"measure","measure":"net"},"right":{"kind":"measure","measure":"amount"}}},
 {"kind":"derived","id":"net","dataset":"sales","expr":{"kind":"binary","op":"sub","left":{"kind":"measure","measure":"amount"},"right":{"kind":"measure","measure":"cost"}}},
 {"kind":"metric","id":"amount","dataset":"sales","metricCode":"gross","version":"1"},
 {"kind":"metric","id":"cost","dataset":"fees","metricCode":"deduction","version":"2"}],
 "layout":{"dataset":"sales","analytics":{"relations":[{"dataset":"fees","keys":[{"master":"region","detail":"area"}]}]},
 "cells":[{"content":{"kind":"dimension","field":"region"}},{"content":{"kind":"dimension","field":"seller"}},{"content":{"kind":"measure","measure":"rate"}}]}}
""";

    private SemanticDrill.DrillResult level(
            String key, String total, SemanticDrill.DrillGroup... rows) {
        return new SemanticDrill.DrillResult(
                "hidden",
                Map.of(),
                Map.of(),
                List.of(),
                false,
                List.of(key),
                false,
                key,
                total,
                List.of(rows));
    }

    @Test
    void derivedTotalsUseGovernedOperandsAndAlignDifferentKeysByMemberNotPosition()
            throws Exception {
        var doc = mapper.readTree(CROSS);
        assertEquals(List.of(new RunDrill.RunMetric("rate", "Margin")), drill.catalog(doc));
        when(engine.aggregate(any(), any(), any()))
                .thenAnswer(
                        call -> {
                            var q = call.getArgument(0, SemanticDrill.DrillRequest.class);
                            assertEquals(Set.of(q.dimension()), call.getArgument(1, Set.class));
                            if (q.metric().equals("gross")) {
                                assertEquals("region", q.dimension());
                                return level(
                                        "region",
                                        "100",
                                        new SemanticDrill.DrillGroup("A", "80"),
                                        new SemanticDrill.DrillGroup("B", "20"));
                            }
                            assertEquals("area", q.dimension());
                            assertEquals("costs", q.model());
                            assertEquals(1, call.getArgument(2, List.class).size());
                            return level(
                                    "area",
                                    "30",
                                    new SemanticDrill.DrillGroup("B", "10"),
                                    new SemanticDrill.DrillGroup("A", "20"));
                        });
        var result =
                drill.query(doc, Map.of(), new RunDrill.RunDrillQuery("rate", "region", Map.of()));
        assertEquals("0.7", result.total());
        assertEquals(List.of("region"), result.available());
        assertEquals(Map.of("region", "Area"), result.labels());
        assertEquals(
                List.of(
                        new SemanticDrill.DrillGroup("A", "0.75"),
                        new SemanticDrill.DrillGroup("B", "0.5")),
                result.groups());
        verify(engine, times(2)).aggregate(any(), any(), any());
        assertFalse(mapper.writeValueAsString(result).contains("cost"));
        assertThrows(
                Problem.class,
                () ->
                        drill.query(
                                doc, Map.of(), new RunDrill.RunDrillQuery("net", null, Map.of())));
    }

    @Test
    void ambiguousMissingAndCyclicDependenciesNeverProducePartialResults() throws Exception {
        var doc = mapper.readTree(CROSS);
        when(engine.aggregate(any(), any(), any()))
                .thenReturn(
                        level("region", "10", new SemanticDrill.DrillGroup("A", "10")),
                        level("area", "5", new SemanticDrill.DrillGroup("B", "5")));
        assertEquals(
                "DRILL_ALIGNMENT",
                assertThrows(
                                Problem.class,
                                () ->
                                        drill.query(
                                                doc,
                                                Map.of(),
                                                new RunDrill.RunDrillQuery(
                                                        "rate", "region", Map.of())))
                        .getMessage());
        assertTrue(
                drill.catalog(
                                mapper.readTree(
                                        CROSS.replace(
                                                "\"detail\":\"area\"", "\"detail\":\"missing\"")))
                        .isEmpty());
        assertTrue(
                drill.catalog(
                                mapper.readTree(
                                        CROSS.replace(
                                                "\"measure\":\"net\"", "\"measure\":\"rate\"")))
                        .isEmpty());
        assertTrue(
                drill.catalog(
                                mapper.readTree(
                                        CROSS.replace(
                                                "\"measure\":\"net\"", "\"measure\":\"unknown\"")))
                        .isEmpty());
    }
}

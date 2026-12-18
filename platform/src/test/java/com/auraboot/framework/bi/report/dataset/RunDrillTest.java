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
}

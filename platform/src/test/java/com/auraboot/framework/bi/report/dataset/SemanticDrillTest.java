package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.semantic.dto.SemanticModelDTO;
import com.auraboot.framework.semantic.parser.SemanticYamlParser;

import org.junit.jupiter.api.Test;

import java.util.*;

class SemanticDrillTest {
    private final SemanticModelDTO model =
            new SemanticYamlParser()
                    .parse(
                            """
version: "0.1"
semantic_model:
  code: invoices
  model_ref: orders
  label: { en-US: Orders }
  primary_entity: order_id
entities:
  - { name: order_id, type: primary, field_ref: id }
dimensions:
  - { code: region, type: categorical, field_ref: area }
  - { code: seller, type: categorical, field_ref: user_code }
  - { code: date, type: time, field_ref: posted, time_grains: [month] }
measures:
  - { code: revenue, agg: SUM, expr: price }
  - { code: sellers, agg: COUNT_DISTINCT, field_ref: user_code }
  - { code: complex, agg: SUM, expr: "price * qty" }
metrics:
  - code: per_seller
    label: { en-US: Sales per seller }
    type: ratio
    type_params: { numerator: revenue, denominator: sellers }
""");

    private List<String> options(String field, String value, String next) {
        return SemanticDrill.dimensions(
                model,
                new SemanticDrill.DrillRequest(
                        "invoices", "0.1", "perSeller", "0.1", Map.of(field, value), next));
    }

    @Test
    void onlyUnboundCategoricalDimensionsCanBeExpanded() {
        assertEquals(List.of("seller"), options("region", "East", "seller"));
        assertThrows(Problem.class, () -> options("region", "East", "region"));
        assertThrows(Problem.class, () -> options("region", "East", "date"));
        assertThrows(Problem.class, () -> options("unpublished", "East", "seller"));
        assertThrows(Problem.class, () -> options("region", " ", "seller"));
    }

    @Test
    void traceRatioInNumeratorOrderWithoutSendingExpressions() {
        var components =
                SemanticDrill.components(
                        model, "ratio", Map.of("denominator", "sellers", "numerator", "revenue"));
        assertEquals(
                List.of(
                        new SemanticDrill.DrillComponent("revenue", "SUM", "price"),
                        new SemanticDrill.DrillComponent("sellers", "COUNT_DISTINCT", "user_code")),
                components);
        assertNull(
                SemanticDrill.components(model, "simple", Map.of("measure", "complex"))
                        .getFirst()
                        .field());
        assertThrows(
                Problem.class,
                () -> SemanticDrill.components(model, "simple", Map.of("measure", "unknown")));
        assertThrows(Problem.class, () -> SemanticDrill.components(model, "derived", Map.of()));
    }
}

package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.semantic.dto.SemanticModelDTO;
import com.auraboot.framework.semantic.parser.SemanticYamlParser;

import org.junit.jupiter.api.Test;

import java.time.LocalDate;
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
  - { code: date, type: time, field_ref: posted, time_grains: [year, quarter, month, week, day] }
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
        return DrillDimensions.resolve(
                        model,
                        new SemanticDrill.DrillRequest(
                                "invoices", "0.1", "perSeller", "0.1", Map.of(field, value), next))
                .available();
    }

    @Test
    void onlyUnboundCategoricalDimensionsCanBeExpanded() {
        assertEquals(
                List.of(
                        "seller",
                        "date__year",
                        "date__quarter",
                        "date__month",
                        "date__week",
                        "date__day"),
                options("region", "East", "seller"));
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

    @Test
    void calendarBucketsAreAlignedAndHalfOpen() {
        var december = LocalDate.of(2025, 12, 1);
        assertEquals(LocalDate.of(2026, 1, 1), DrillDimensions.upperBound(december, "month"));
        assertEquals(
                LocalDate.of(2026, 1, 1),
                DrillDimensions.upperBound(december.minusMonths(2), "quarter"));
        assertEquals(
                LocalDate.of(2024, 3, 1),
                DrillDimensions.upperBound(LocalDate.of(2024, 2, 1), "month"));
        assertThrows(Problem.class, () -> options("date__month", "2025-12-02", null));
        assertThrows(Problem.class, () -> options("date__year", "2025-01-01", "date__year"));
        assertThrows(Problem.class, () -> options("date__week", "2025-12-02", "date__day"));
        assertThrows(Problem.class, () -> options("date__day", "2025-02-29", null));
        assertThrows(Problem.class, () -> options("date__hour", "2025-12-01", null));
    }

    @Test
    void intersectWeeksWithParentMonthAndRejectDisjointPeriods() {
        var levels =
                DrillDimensions.resolve(
                        model,
                        new SemanticDrill.DrillRequest(
                                "invoices",
                                "0.1",
                                "perSeller",
                                "0.1",
                                Map.of("date__month", "2026-01-01", "date__week", "2025-12-29"),
                                "date__day"));
        assertEquals(List.of("region", "seller", "date__day"), levels.available());
        assertEquals(LocalDate.of(2026, 1, 1), levels.predicates().get(0).getValue());
        assertEquals(LocalDate.of(2026, 1, 5), levels.predicates().get(1).getValue());
        assertEquals("2026-01-03", levels.member("2026-01-03T00:00:00"));
        assertThrows(
                Problem.class,
                () ->
                        DrillDimensions.resolve(
                                model,
                                new SemanticDrill.DrillRequest(
                                        "invoices",
                                        "0.1",
                                        "perSeller",
                                        "0.1",
                                        Map.of(
                                                "date__month",
                                                "2026-01-01",
                                                "date__year",
                                                "2025-01-01"),
                                        null)));
    }
}

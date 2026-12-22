package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.layout.OutputPolicy;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;

/** Publication-only checks on a bound document. Drafts remain editable. */
final class ReleaseQuality {
    private ReleaseQuality() {}

    static void check(JsonNode doc) {
        require(!doc.path("title").asText("").isBlank(), 422, "EMPTY_REPORT_TITLE");
        for (var tab : WorkbookGrid.ordered(doc)) {
            var source = tab.at("/page/subtotalSource");
            require(source.isMissingNode() || OutputPolicy.validSource(tab, source.asText()),
                    422, "PAGE_CONTRIBUTION");
        }
        var charts = OutputPolicy.charts(doc);
        require(charts.stream().noneMatch(c -> "blocked".equals(c.mode())),
                422, "CHART_CAPACITY");
        require(OutputPolicy.satisfies(doc, charts), 422, "CHART_REQUIRED");
        var layout = doc.path("layout");
        for (var block : layout.path("blocks")) {
            require(!block.has("title") || !block.path("title").asText().isBlank(),
                    422, "EMPTY_BLOCK_TITLE");
            if ("table".equals(block.path("kind").asText()))
                for (var column : block.path("columns"))
                    require(!column.path("label").asText().isBlank(), 422, "EMPTY_COLUMN_LABEL");
        }
        if (!"error".equals(doc.at("/policy/divisionByZero").asText())) return;
        checkSheet(layout);
        for (var tab : layout.path("tabs")) checkSheet(tab.path("layout"));
    }

    private static void checkSheet(JsonNode sheet) {
        for (var cell : sheet.path("cells")) {
            var content = cell.path("content");
            if ("formula".equals(content.path("kind").asText()))
                checkExpression(content.path("expr"));
        }
    }

    // Follow only eager arithmetic. IF branches and lookup defaults are lazy.
    private static void checkExpression(JsonNode expr) {
        switch (expr.path("kind").asText()) {
            case "binary" -> {
                var right = expr.path("right");
                if ("div".equals(expr.path("op").asText())
                        && "number".equals(right.path("kind").asText()))
                    require(new BigDecimal(right.path("value").asText()).signum() != 0,
                            422, "FORMULA_ZERO_DIVISOR");
                checkExpression(expr.path("left"));
                checkExpression(right);
            }
            case "abs", "round" -> checkExpression(expr.path("value"));
            case "if" -> checkExpression(expr.path("condition"));
            default -> { }
        }
    }
}

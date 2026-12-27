package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.dataset.ReportInstances;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;
import java.util.function.Supplier;

/** Compare the imported reference with the actual publication candidate, never a client verdict. */
final class WorkbookProof {
    private WorkbookProof() {}

    static void check(JsonNode doc, Supplier<List<ReportInstances.Cell>> calculate) {
        check(doc, Map.of(), calculate);
    }

    static void check(
            JsonNode doc,
            Map<String, BigDecimal> formulas,
            Supplier<List<ReportInstances.Cell>> calculate) {
        if (!doc.has("workbookProof")) return;
        var proof = doc.path("workbookProof");
        for (var issue : proof.path("omissions")) {
            String kind = issue.asText().substring(issue.asText().lastIndexOf('·') + 1).trim();
            require(
                    !Set.of("chart", "objects", "chart span", "print area", "brk").contains(kind),
                    422,
                    "WORKBOOK_OUTPUT");
        }
        var book = WorkbookGrid.ordered(doc);
        var sheets = proof.path("sheets");
        require(book.size() == sheets.size(), 422, "WORKBOOK_SHEETS");
        var styles = index(doc.path("styles"));
        var measures = index(doc.path("measures"));
        var datasets = index(doc.path("datasets"));
        var locked = new HashMap<String, BigDecimal>(formulas);
        for (int i = 0; i < book.size(); i++) {
            var sheet = sheets.get(i);
            var live = book.get(i);
            var grid = live.path("layout");
            require(
                    sheet.path("name").equals(grid.at("/sheet/name"))
                            && sheet.path("dataset").equals(grid.path("dataset")),
                    422,
                    "WORKBOOK_SHEETS");
            var breaks = new ArrayList<String>();
            for (var row : grid.path("rows"))
                if (row.path("breakAfter").asBoolean()) breaks.add(row.path("id").asText());
            require(
                    sheet.path("page").equals(live.path("page"))
                            && sheet.path("headers").equals(grid.path("repeatHeaderRows"))
                            && sheet.path("merges").equals(grid.path("merges"))
                            && breaks.equals(
                                    java.util.stream.StreamSupport.stream(
                                                    sheet.path("breaks").spliterator(), false)
                                            .map(JsonNode::asText)
                                            .toList()),
                    422,
                    "WORKBOOK_PAGE");
            if (sheet.has("widths")) {
                dimensions(sheet.path("widths"), grid.path("columns"), "widthMm");
                dimensions(sheet.path("heights"), grid.path("rows"), "heightMm");
            }
            var dataset = datasets.get(grid.path("dataset").asText());
            require(dataset != null, 422, "WORKBOOK_DATASET");
            var fields = index(dataset.path("fields"));
            WorkbookGroups.check(sheet, fields);
            var cells = index(grid.path("cells"));
            require(cells.size() == sheet.path("checks").size(), 422, "WORKBOOK_CONTENT");
            var rows = positions(grid.path("rows"));
            var columns = positions(grid.path("columns"));
            for (var check : sheet.path("checks")) {
                String id = check.path("id").asText();
                var cell = cells.get(id);
                require(
                        cell != null
                                && check.path("ref")
                                        .asText()
                                        .equals(
                                                address(
                                                        columns.getOrDefault(
                                                                cell.path("column").asText(), 0),
                                                        rows.getOrDefault(
                                                                cell.path("row").asText(), 0))),
                        422,
                        "WORKBOOK_ADDRESS");
                require(check.path("chart").equals(cell.path("chart")), 422, "WORKBOOK_CHART");
                if (sheet.has("widths"))
                    require(
                            Objects.equals(
                                            check.get("appearance"),
                                            styles.get(cell.path("style").asText()))
                                    && check.path("format").equals(cell.path("format")),
                            422,
                            "WORKBOOK_LAYOUT");
                var content = check.path("content");
                if (!"number".equals(content.path("kind").asText())
                        || check.path("locked").asBoolean())
                    require(content.equals(cell.path("content")), 422, "WORKBOOK_CONTENT");
                if (check.has("field")) {
                    var measure = measures.get(content.path("measure").asText());
                    var field = fields.get(check.path("field").asText());
                    require(
                            field != null
                                    && field.path("type").equals(check.path("fieldType"))
                                    && measure != null
                                    && "aggregate".equals(measure.path("kind").asText())
                                    && "sum".equals(measure.path("op").asText())
                                    && measure.path("dataset").equals(grid.path("dataset"))
                                    && measure.path("groupMatch").equals(check.path("groupMatch"))
                                    && measure.path("field").equals(check.path("field")),
                            422,
                            "WORKBOOK_FIELD");
                }
                if (check.path("locked").asBoolean() && !formulas.containsKey(id)) {
                    require(check.has("original"), 422, "WORKBOOK_VALUE");
                    locked.put(id, new BigDecimal(check.path("original").asText()));
                }
            }
        }
        if (locked.isEmpty()) return;
        var seen = new HashSet<String>();
        for (var instance : calculate.get()) {
            var expected = locked.get(instance.id());
            if (expected == null) continue;
            String value = instance.value();
            require(
                    seen.add(instance.id())
                            && value != null
                            && value.matches("-?\\d+(\\.\\d+)?")
                            && expected.compareTo(new BigDecimal(value)) == 0,
                    422,
                    "WORKBOOK_VALUE");
        }
        require(seen.size() == locked.size(), 422, "WORKBOOK_VALUE");
    }

    private static void dimensions(JsonNode sizes, JsonNode tracks, String key) {
        require(sizes.size() == tracks.size(), 422, "WORKBOOK_LAYOUT");
        for (int i = 0; i < tracks.size(); i++)
            require(
                    sizes.get(i).decimalValue().compareTo(tracks.get(i).path(key).decimalValue())
                            == 0,
                    422,
                    "WORKBOOK_LAYOUT");
    }

    private static Map<String, JsonNode> index(JsonNode items) {
        var result = new HashMap<String, JsonNode>();
        for (var item : items) result.put(item.path("id").asText(), item);
        return result;
    }

    private static Map<String, Integer> positions(JsonNode items) {
        var result = new HashMap<String, Integer>();
        for (var item : items) result.put(item.path("id").asText(), result.size() + 1);
        return result;
    }

    private static String address(int column, int row) {
        String name = "";
        for (int i = column; i > 0; i = (i - 1) / 26) name = (char) ('A' + (i - 1) % 26) + name;
        return name + row;
    }
}

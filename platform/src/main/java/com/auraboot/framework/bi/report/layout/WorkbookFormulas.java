package com.auraboot.framework.bi.report.layout;

import com.fasterxml.jackson.databind.JsonNode;

import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xssf.usermodel.XSSFCell;

import java.util.*;

/** Only emit closed, numeric expressions whose references have a unique exported address. */
final class WorkbookFormulas {
    private final Map<String, XSSFCell> cells = new HashMap<>();
    private final Set<String> repeated = new HashSet<>();
    private final Map<String, JsonNode> expressions = new HashMap<>();

    void register(BookLayout.Frame frame, PaperLayout.Box box, XSSFCell cell) {
        if (cells.putIfAbsent(box.id(), cell) != null) repeated.add(box.id());
        var expr = frame.formulas().get(box.id());
        if (expr != null) expressions.put(box.id(), expr);
    }

    private String ref(JsonNode node, XSSFCell owner, boolean qualify) {
        String id = node.path("cell").asText();
        var c = cells.get(id);
        if (c == null || repeated.contains(id) || c.getCellType() != CellType.NUMERIC) return null;
        var prefix =
                qualify && owner.getSheet() != c.getSheet()
                        ? "'" + c.getSheet().getSheetName().replace("'", "''") + "'!"
                        : "";
        return prefix
                + new CellReference(
                                c.getRowIndex(),
                                c.getColumnIndex(),
                                "absolute".equals(node.path("rowMode").asText()),
                                "absolute".equals(node.path("columnMode").asText()))
                        .formatAsString();
    }

    private String render(JsonNode n, XSSFCell owner) {
        String op = n.path("op").asText();
        return switch (n.path("kind").asText()) {
            case "number" -> n.path("value").asText();
            case "cell" -> ref(n, owner, true);
            case "binary" -> {
                var left = render(n.path("left"), owner);
                var right = render(n.path("right"), owner);
                var symbol =
                        switch (op) {
                            case "add" -> "+";
                            case "sub" -> "-";
                            case "mul" -> "*";
                            case "div" -> "/";
                            case "eq" -> "=";
                            case "ne" -> "<>";
                            case "gt" -> ">";
                            case "lt" -> "<";
                            case "ge" -> ">=";
                            default -> "<=";
                        };
                yield left == null || right == null ? null : "(" + left + symbol + right + ")";
            }
            case "if" -> {
                var a = render(n.path("condition"), owner);
                var b = render(n.path("then"), owner);
                var c = render(n.path("else"), owner);
                yield a == null || b == null || c == null
                        ? null
                        : "IF(" + a + "," + b + "," + c + ")";
            }
            case "round", "abs" -> {
                var v = render(n.path("value"), owner);
                yield v == null
                        ? null
                        : n.has("scale")
                                ? "ROUND(" + v + "," + n.path("scale").asInt() + ")"
                                : "ABS(" + v + ")";
            }
            case "reduce" -> {
                var over = n.path("over");
                String arg;
                if (over.has("start")) {
                    var a = over.path("start");
                    var b = over.path("end");
                    var x = ref(a, owner, true);
                    var y = ref(b, owner, false);
                    if (x == null
                            || y == null
                            || cells.get(a.path("cell").asText()).getSheet()
                                    != cells.get(b.path("cell").asText()).getSheet()) yield null;
                    arg = x + ":" + y;
                } else arg = ref(over, owner, true);
                yield arg == null
                        ? null
                        : ("avg".equals(op) ? "AVERAGE" : op.toUpperCase(Locale.ROOT))
                                + "("
                                + arg
                                + ")";
            }
            default -> null;
        };
    }

    void write() {
        var pending = new HashMap<XSSFCell, String>();
        expressions.forEach(
                (id, expr) -> {
                    var c = cells.get(id);
                    if (repeated.contains(id) || c.getCellType() != CellType.NUMERIC) return;
                    var formula = render(expr, c);
                    if (formula != null && formula.length() <= 8192) pending.put(c, formula);
                });
        pending.forEach(
                (c, formula) -> {
                    double cached = c.getNumericCellValue();
                    c.setCellFormula(formula);
                    c.setCellValue(cached);
                });
    }
}

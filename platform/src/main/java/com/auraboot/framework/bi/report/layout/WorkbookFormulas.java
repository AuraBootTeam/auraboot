package com.auraboot.framework.bi.report.layout;

import com.fasterxml.jackson.databind.JsonNode;

import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xssf.usermodel.XSSFCell;

import java.util.*;

/** Only emit closed expressions whose references have a unique exported address. */
final class WorkbookFormulas {
    private record Instance(String id, List<Object> row, List<Object> column) {}

    private static final class Track {
        XSSFCell first, last;
        boolean contiguous = true;

        void append(XSSFCell cell) {
            if (first == null) first = cell;
            else
                contiguous &=
                        first.getSheet() == cell.getSheet()
                                && (cell.getColumnIndex() == first.getColumnIndex()
                                                && cell.getRowIndex() == last.getRowIndex() + 1
                                        || cell.getRowIndex() == first.getRowIndex()
                                                && cell.getColumnIndex()
                                                        == last.getColumnIndex() + 1);
            last = cell;
        }
    }

    private final Map<String, Track> tracks = new HashMap<>();
    private final Map<XSSFCell, Instance> instances = new IdentityHashMap<>();
    private final Map<Instance, XSSFCell> addresses = new HashMap<>();
    private final Set<Instance> ambiguous = new HashSet<>();
    private final Map<XSSFCell, JsonNode> expressions = new IdentityHashMap<>();

    void register(BookLayout.Frame frame, PaperLayout.Box box, XSSFCell cell) {
        var instance = new Instance(box.id(), box.row(), box.column());
        instances.put(cell, instance);
        if (addresses.putIfAbsent(instance, cell) != null) ambiguous.add(instance);
        tracks.computeIfAbsent(box.id(), k -> new Track()).append(cell);
        var expr = frame.formulas().get(box.id());
        if (expr != null) expressions.put(cell, expr);
    }

    private String ref(JsonNode node, XSSFCell owner, boolean qualify) {
        String id = node.path("cell").asText();
        var track = tracks.get(id);
        if (track == null) return null;
        var target = track.first;
        if (track.first != track.last) {
            var key = instances.get(owner);
            var aligned = new Instance(id, key.row(), key.column());
            target = addresses.get(aligned);
            if (target == null
                    || target.getSheet() != owner.getSheet()
                    || ambiguous.contains(aligned)) return null;
        }
        return address(node, owner, qualify, target);
    }

    private String range(JsonNode node, XSSFCell owner, boolean reduction) {
        var a = node.path("start");
        var b = node.path("end");
        var left = tracks.get(a.path("cell").asText());
        var right = tracks.get(b.path("cell").asText());
        if (left == null || right == null || left.first.getSheet() != right.last.getSheet())
            return null;
        if (left.first != left.last || right.first != right.last) {
            if (left != right || !left.contiguous) return null;
            var key = instances.get(owner);
            if (reduction && (!key.row().isEmpty() || !key.column().isEmpty())) return null;
        }
        String start = address(a, owner, true, left.first),
                end = address(b, owner, false, right.last);
        return start == null || end == null ? null : start + ":" + end;
    }

    private String address(JsonNode node, XSSFCell owner, boolean qualify, XSSFCell c) {
        if (c.getCellType() == CellType.BLANK) return null;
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
            case "omitted" -> "";
            case "literal" -> {
                String literal = "\"" + n.path("text").asText().replace("\"", "\"\"") + "\"";
                if (!n.has("operand")) yield literal;
                String address = ref(n.path("operand"), owner, true);
                yield address == null ? null : literal + "&" + address;
            }
            case "range" -> range(n, owner, false);
            case "lookup" -> {
                var args = new ArrayList<String>();
                for (var arg : n.path("args")) {
                    var str = render(arg, owner);
                    if (str == null) yield null;
                    args.add(str);
                }
                yield ("xlookup".equals(op) ? "_xlfn.XLOOKUP" : op.toUpperCase(Locale.ROOT))
                        + "("
                        + String.join(",", args)
                        + ")";
            }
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
                String arg = over.has("start") ? range(over, owner, true) : ref(over, owner, true);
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
                (c, expr) -> {
                    if (ambiguous.contains(instances.get(c))
                            || (c.getCellType() != CellType.NUMERIC
                                    && !(c.getCellType() == CellType.STRING
                                            && "lookup".equals(expr.path("kind").asText()))))
                        return;
                    var formula = render(expr, c);
                    if (formula != null && formula.length() <= 8192) pending.put(c, formula);
                });
        pending.forEach(
                (c, formula) -> {
                    if (c.getCellType() == CellType.STRING) {
                        String text = c.getStringCellValue();
                        c.setCellFormula(formula);
                        c.setCellValue(text);
                        return;
                    }
                    double cached = c.getNumericCellValue();
                    c.setCellFormula(formula);
                    c.setCellValue(cached);
                });
    }
}

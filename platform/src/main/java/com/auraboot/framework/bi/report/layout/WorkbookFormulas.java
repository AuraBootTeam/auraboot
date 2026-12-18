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
        String value = address(node, owner, qualify, target);
        if (node.path("spill").asBoolean()) {
            if (value == null || !expressions.containsKey(target)) return null;
            return "_xlfn.ANCHORARRAY(" + value + ")";
        }
        return value;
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
            case "array" -> {
                String input = render(n.path("input"), owner);
                if (input == null) yield null;
                String byColumn = n.path("byColumn").asBoolean() ? "1" : "0";
                if (op.equals("sort"))
                    yield "_xlfn._xlws.SORT("
                            + input
                            + ","
                            + n.path("index").asInt(1)
                            + ","
                            + n.path("order").asInt(1)
                            + ","
                            + byColumn
                            + ")";
                if (op.equals("unique"))
                    yield "_xlfn.UNIQUE("
                            + input
                            + ","
                            + byColumn
                            + ","
                            + (n.path("once").asBoolean() ? 1 : 0)
                            + ")";
                String mask = render(n.path("include"), owner);
                if (mask == null) yield null;
                if (n.has("compare")) {
                    String criterion = render(n.path("criterion"), owner);
                    if (criterion == null) yield null;
                    mask +=
                            Map.of(
                                                    "eq", "=", "ne", "<>", "gt", ">", "ge", ">=",
                                                    "lt", "<", "le", "<=")
                                            .get(n.path("compare").asText())
                                    + criterion;
                }
                String fallback = n.has("fallback") ? render(n.path("fallback"), owner) : "";
                yield fallback == null
                        ? null
                        : "_xlfn._xlws.FILTER("
                                + input
                                + ","
                                + mask
                                + (fallback.isEmpty() ? "" : "," + fallback)
                                + ")";
            }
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

    private static boolean dynamic(JsonNode n) {
        return n.findValuesAsText("kind").contains("array") || !n.findValues("spill").isEmpty();
    }

    void write(org.apache.poi.xssf.usermodel.XSSFWorkbook book) throws java.io.IOException {
        Map<String, int[]> bounds = new HashMap<>();
        for (var key : tracks.keySet())
            if (key.contains("#")) {
                var parts = key.split("#");
                var size = bounds.computeIfAbsent(parts[0], x -> new int[2]);
                size[0] = Math.max(size[0], Integer.parseInt(parts[1]));
                size[1] = Math.max(size[1], Integer.parseInt(parts[2]));
            }
        var pending = new HashMap<XSSFCell, String>();
        expressions.forEach(
                (c, expr) -> {
                    if (!dynamic(expr)
                            && (ambiguous.contains(instances.get(c))
                                    || (c.getCellType() != CellType.NUMERIC
                                            && !(c.getCellType() == CellType.STRING
                                                    && "lookup"
                                                            .equals(expr.path("kind").asText())))))
                        return;
                    var formula = render(expr, c);
                    if (formula != null && formula.length() <= 8192) pending.put(c, formula);
                });
        if (pending.keySet().stream().anyMatch(c -> dynamic(expressions.get(c)))) metadata(book);
        pending.forEach(
                (c, formula) -> {
                    if (dynamic(expressions.get(c))) {
                        var s = bounds.getOrDefault(instances.get(c).id(), new int[2]);
                        var ct = c.getCTCell();
                        if (c.getCellType() == CellType.STRING) {
                            String text = c.getStringCellValue();
                            ct.setT(
                                    org.openxmlformats.schemas.spreadsheetml.x2006.main.STCellType
                                            .STR);
                            ct.setV(text);
                        }
                        ct.setCm(1L);
                        var f = ct.addNewF();
                        f.setStringValue(formula);
                        f.setT(
                                org.openxmlformats.schemas.spreadsheetml.x2006.main
                                        .STCellFormulaType.ARRAY);
                        int r = c.getRowIndex(), col = c.getColumnIndex();
                        f.setRef(
                                new org.apache.poi.ss.util.CellRangeAddress(
                                                r, r + s[0], col, col + s[1])
                                        .formatAsString());
                        return;
                    }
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

    private static void metadata(org.apache.poi.xssf.usermodel.XSSFWorkbook book)
            throws java.io.IOException {
        try {
            var part =
                    org.apache.poi.openxml4j.opc.PackagingURIHelper.createPartName(
                            "/xl/metadata.xml");
            var meta =
                    book.getPackage()
                            .createPart(
                                    part,
                                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml");
            book.getPackagePart()
                    .addRelationship(
                            part,
                            org.apache.poi.openxml4j.opc.TargetMode.INTERNAL,
                            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata");
            String xml =
                    """
<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">
<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>
<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>
<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>
""";
            try (var stream = meta.getOutputStream()) {
                stream.write(xml.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
        } catch (org.apache.poi.openxml4j.exceptions.InvalidFormatException e) {
            throw new java.io.IOException(e);
        }
    }
}

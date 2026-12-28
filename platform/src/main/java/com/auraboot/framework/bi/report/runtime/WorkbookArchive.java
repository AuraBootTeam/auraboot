package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import lombok.RequiredArgsConstructor;

import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.util.*;

/**
 * Preserve the original independently of the editable DSL. Never return a source workbook via
 * mapping lookup.
 */
@Service
@RequiredArgsConstructor
public class WorkbookArchive {
    private final JdbcTemplate db;
    private final RunSecurity security;

    public record Upload(byte[] file, String digest, String structure, JsonNode proof) {}

    public record Receipt(UUID archive, String digest) {}

    public record Mapping(int tab, String ref, String field, String fieldType) {}

    public Receipt store(Upload input) {
        var a = actor();
        require(
                input.file() != null
                        && input.file().length <= 8388608
                        && input.structure() != null
                        && input.structure().matches("[a-f0-9]{64}")
                        && input.proof() instanceof ObjectNode,
                422,
                "WORKBOOK_INPUT");
        String digest = hash(input.file());
        require(digest.equals(input.digest()), 422, "WORKBOOK_DIGEST");
        validate(input.file(), input.proof());
        UUID id = UUID.randomUUID();
        ObjectNode proof = input.proof().deepCopy();
        proof.put("archive", id.toString()).put("digest", digest);
        db.update(
                """
                insert into ab_report_workbook_archive
                (archive_id,tenant_id,env_id,member_id,digest,structure,original,proof)
                values (?,?,?,?,?,?,?,?::jsonb)
                """,
                id,
                a.tenantId(),
                env(a),
                a.memberId(),
                digest,
                input.structure(),
                input.file(),
                proof.toString());
        return new Receipt(id, digest);
    }

    // Native Excel charts reference labels across physical pages. Preserve their exact
    // text (including leading zeros), while comparing numeric results independent of scale.
    public record Expected(BigDecimal number, String text) {
        boolean matches(String actual) {
            if (actual == null) return false;
            if (number == null) return actual.equals(text);
            return actual.matches("-?\\d+(\\.\\d+)?") && number.compareTo(new BigDecimal(actual)) == 0;
        }
    }

    static Map<String, Expected> validate(byte[] file, JsonNode proof) {
        return validate(file, proof, null);
    }

    private static Map<String, Expected> validate(
            byte[] file, JsonNode proof, JsonNode candidate) {
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(file))) {
            var sheets = proof.path("sheets");
            require(
                    !book.isMacroEnabled()
                            && book.getExternalLinksTable().isEmpty()
                            && sheets.isArray()
                            && sheets.size() == book.getNumberOfSheets()
                            && !sheets.isEmpty()
                            && sheets.size() <= 16,
                    422,
                    "WORKBOOK_ORIGINAL");
            var tabs =
                    candidate == null
                            ? null
                            : com.auraboot.framework.bi.report.compiler.WorkbookGrid.ordered(
                                    candidate);
            require(tabs == null || tabs.size() == sheets.size(), 422, "WORKBOOK_SHEETS");
            var ids = new HashSet<String>();
            var formulas = new LinkedHashMap<String, org.apache.poi.ss.usermodel.Cell>();
            long budget = 100000;
            for (int i = 0; i < sheets.size(); i++) {
                var sheet = book.getSheetAt(i);
                var baseline = sheets.get(i);
                int height = baseline.path("heights").size(),
                        width = baseline.path("widths").size();
                budget -= (long) height * width;
                require(
                        sheet.getSheetName().equals(baseline.path("name").asText())
                                && width > 0
                                && height > 0
                                && budget >= 0
                                && !book.isSheetHidden(i)
                                && !book.isSheetVeryHidden(i),
                        422,
                        "WORKBOOK_ORIGINAL");
                var seen = new HashMap<String, JsonNode>();
                var anchors = new HashMap<String, String>();
                for (var item : baseline.path("checks")) {
                    String address = item.path("ref").asText(), id = item.path("id").asText();
                    var ref = new CellReference(address);
                    require(
                            !id.isBlank()
                                    && ids.add(id)
                                    && seen.put(address, item) == null
                                    && ref.getRow() >= 0
                                    && ref.getRow() < height
                                    && ref.getCol() >= 0
                                    && ref.getCol() < width
                                    && address.equals(
                                            new org.apache.poi.ss.util.CellAddress(
                                                            ref.getRow(), ref.getCol())
                                                    .formatAsString()),
                            422,
                            "WORKBOOK_ORIGINAL");
                    anchors.put(id, address);
                    var row = sheet.getRow(ref.getRow());
                    var cell = row == null ? null : row.getCell(ref.getCol());
                    String kind = item.at("/content/kind").asText();
                    if (cell == null || cell.getCellType() == CellType.BLANK) {
                        require(
                                kind.equals("text")
                                        && item.at("/content/text").asText().isBlank()
                                        && !item.has("original")
                                        && !item.has("field"),
                                422,
                                "WORKBOOK_ORIGINAL");
                        continue;
                    }
                    require(
                            item.has("formula") == (cell.getCellType() == CellType.FORMULA)
                                    && item.has("field") == kind.equals("measure"),
                            422,
                            "WORKBOOK_ORIGINAL");
                    switch (cell.getCellType()) {
                        case FORMULA -> {
                            String formula = cell.getCellFormula();
                            var raw = cell.getCTCell().getF();
                            String source =
                                    raw.isSetSi()
                                            ? sheet.getSharedFormula((int) raw.getSi())
                                                    .getStringValue()
                                            : formula;
                            require(
                                    kind.equals("formula")
                                            && source.equals(item.path("formula").asText())
                                            && formula.length() <= 1024
                                            && formulas.size() < 1000,
                                    422,
                                    "WORKBOOK_ORIGINAL");
                            formulas.put(id, cell);
                        }
                        case NUMERIC -> {
                            if (kind.equals("text")
                                    && org.apache.poi.ss.usermodel.DateUtil.isCellDateFormatted(
                                            cell)) {
                                require(
                                        cell.getLocalDateTimeCellValue()
                                                .toLocalDate()
                                                .toString()
                                                .equals(item.at("/content/text").asText()),
                                        422,
                                        "WORKBOOK_ORIGINAL");
                                break;
                            }
                            require(
                                    (kind.equals("number") || kind.equals("measure"))
                                            && (!item.has("field")
                                                    || item.path("locked").asBoolean())
                                            && item.has("original"),
                                    422,
                                    "WORKBOOK_VALUE");
                            var value = new BigDecimal(cell.getRawValue());
                            require(
                                    value.compareTo(new BigDecimal(item.path("original").asText()))
                                                    == 0
                                            && (item.has("field")
                                                    || value.compareTo(
                                                                    new BigDecimal(
                                                                            item.at(
                                                                                            "/content/value")
                                                                                    .asText()))
                                                            == 0),
                                    422,
                                    "WORKBOOK_ORIGINAL");
                        }
                        default -> {
                            String literal =
                                    cell.getCellType() == CellType.BOOLEAN
                                            ? (cell.getBooleanCellValue() ? "TRUE" : "FALSE")
                                            : cell.getStringCellValue();
                            require(
                                    kind.equals("text")
                                            && !item.has("original")
                                            && (literal.isEmpty() ? " " : literal)
                                                    .equals(item.at("/content/text").asText()),
                                    422,
                                    "WORKBOOK_ORIGINAL");
                        }
                    }
                }
                for (var row : sheet)
                    for (var cell : row)
                        require(
                                cell.getCellType() == CellType.BLANK
                                        || seen.containsKey(cell.getAddress().formatAsString()),
                                422,
                                "WORKBOOK_ORIGINAL");
                var ranges = new HashSet<String>();
                for (var range : sheet.getMergedRegions())
                    ranges.add(
                            range.getFirstRow()
                                    + ":"
                                    + range.getFirstColumn()
                                    + ":"
                                    + range.getNumberOfCells()
                                    + ":"
                                    + range.getLastColumn());
                for (var merge : baseline.path("merges")) {
                    var start = new CellReference(anchors.get(merge.path("anchor").asText()));
                    int cols = merge.path("columnSpan").asInt(),
                            rows = merge.path("rowSpan").asInt();
                    require(
                            cols > 0
                                    && rows > 0
                                    && start.getRow() + rows <= height
                                    && start.getCol() + cols <= width
                                    && ranges.remove(
                                            start.getRow()
                                                    + ":"
                                                    + start.getCol()
                                                    + ":"
                                                    + (long) cols * rows
                                                    + ":"
                                                    + (start.getCol() + cols - 1)),
                            422,
                            "WORKBOOK_PAGE");
                }
                var titles = sheet.getRepeatingRows();
                require(
                        ranges.isEmpty()
                                && (titles == null || titles.getFirstRow() == 0)
                                && baseline.path("headers").asInt()
                                        == (titles == null
                                                ? 0
                                                : Math.min(
                                                        100,
                                                        Math.min(height, titles.getLastRow() + 1))),
                        422,
                        "WORKBOOK_PAGE");
                dimensions(sheet, baseline);
                if (tabs != null) output(sheet, tabs.get(i));
            }
            var expected = new LinkedHashMap<String, Expected>();
            var evaluator = book.getCreationHelper().createFormulaEvaluator();
            for (var entry : formulas.entrySet()) {
                var value = evaluator.evaluate(entry.getValue());
                require(
                        value != null
                                && (value.getCellType() == CellType.NUMERIC
                                        || value.getCellType() == CellType.STRING),
                        422,
                        "WORKBOOK_FORMULA");
                expected.put(
                        entry.getKey(),
                        value.getCellType() == CellType.STRING
                                ? new Expected(null, value.getStringValue())
                                : new Expected(BigDecimal.valueOf(value.getNumberValue()), null));
            }
            return expected;
        } catch (Problem error) {
            throw error;
        } catch (Exception invalid) {
            throw new Problem(422, "WORKBOOK_ORIGINAL");
        }
    }

    static void output(org.apache.poi.xssf.usermodel.XSSFSheet sheet, JsonNode live) {
        var grid = live.path("layout");
        var xml = sheet.getCTWorksheet();
        var page = live.path("page");
        var setup = xml.getPageSetup();
        String paper =
                switch (setup == null ? 9 : (int) setup.getPaperSize()) {
                    case 1 -> "letter";
                    case 5 -> "legal";
                    case 8 -> "A3";
                    case 11 -> "A5";
                    case 0, 9 -> "A4";
                    default -> throw new Problem(422, "WORKBOOK_PAGE");
                };
        boolean landscape =
                setup != null && "landscape".equals(String.valueOf(setup.getOrientation()));
        boolean actual = setup != null && setup.isSetFitToWidth() && setup.getFitToWidth() == 0;
        require(
                page.at("/paper/size").asText().equals(paper)
                        && page.path("orientation")
                                .asText()
                                .equals(landscape ? "landscape" : "portrait")
                        && page.path("fit").asText().equals(actual ? "actual" : "width"),
                422,
                "WORKBOOK_PAGE");
        var m = xml.getPageMargins();
        var margins =
                Map.of(
                        "top",
                        m == null ? .5 : m.getTop(),
                        "right",
                        m == null ? .5 : m.getRight(),
                        "bottom",
                        m == null ? .5 : m.getBottom(),
                        "left",
                        m == null ? .5 : m.getLeft());
        margins.forEach(
                (side, value) ->
                        require(
                                page.path("marginMm").path(side).asDouble(-1)
                                        == Math.round(value * 254) / 10.0,
                                422,
                                "WORKBOOK_PAGE"));
        var breaks = new HashSet<Long>();
        if (xml.isSetRowBreaks())
            for (var br : xml.getRowBreaks().getBrkList()) breaks.add(br.getId());
        long n = 0;
        for (var row : grid.path("rows"))
            require(breaks.remove(++n) == row.path("breakAfter").asBoolean(), 422, "WORKBOOK_PAGE");
        require(breaks.isEmpty() && !xml.isSetColBreaks(), 422, "WORKBOOK_PAGE");
        String area = sheet.getWorkbook().getPrintArea(sheet.getWorkbook().getSheetIndex(sheet));
        var print = grid.path("printArea");
        if (area == null) require(print.isMissingNode(), 422, "WORKBOOK_PAGE");
        else {
            require(!area.contains(","), 422, "WORKBOOK_PAGE");
            var range =
                    org.apache.poi.ss.util.CellRangeAddress.valueOf(
                            area.substring(area.lastIndexOf('!') + 1));
            require(
                    print.isObject()
                            && print.path("firstRow")
                                    .equals(grid.path("rows").path(range.getFirstRow()).path("id"))
                            && print.path("lastRow")
                                    .equals(grid.path("rows").path(range.getLastRow()).path("id"))
                            && print.path("firstColumn")
                                    .equals(
                                            grid.path("columns")
                                                    .path(range.getFirstColumn())
                                                    .path("id"))
                            && print.path("lastColumn")
                                    .equals(
                                            grid.path("columns")
                                                    .path(range.getLastColumn())
                                                    .path("id")),
                    422,
                    "WORKBOOK_PAGE");
        }
        var drawing = sheet.getDrawingPatriarch();
        int charts = drawing == null ? 0 : drawing.getCharts().size();
        require(drawing == null || drawing.getShapes().size() == charts, 422, "WORKBOOK_OUTPUT");
        for (var cell : grid.path("cells")) if (cell.has("chart")) charts--;
        require(charts == 0, 422, "WORKBOOK_OUTPUT");
    }

    private static void dimensions(org.apache.poi.xssf.usermodel.XSSFSheet sheet, JsonNode proof) {
        var xml = sheet.getCTWorksheet();
        var defaults = xml.getSheetFormatPr();
        double width =
                defaults != null && defaults.isSetDefaultColWidth()
                        ? defaults.getDefaultColWidth()
                        : 10;
        double height = defaults != null ? defaults.getDefaultRowHeight() : 15;
        var widths = new double[proof.path("widths").size()];
        Arrays.fill(widths, width);
        for (var group : xml.getColsList())
            for (var column : group.getColList())
                if (column.isSetWidth())
                    Arrays.fill(
                            widths,
                            (int) Math.min(widths.length, column.getMin() - 1),
                            (int) Math.min(widths.length, column.getMax()),
                            column.getWidth());
        for (int i = 0; i < widths.length; i++)
            mm(proof.path("widths").get(i), widths[i] * 7 * 25.4 / 96);
        for (int i = 0; i < proof.path("heights").size(); i++) {
            var row = sheet.getRow(i);
            mm(
                    proof.path("heights").get(i),
                    (row != null && row.getCTRow().isSetHt() ? row.getCTRow().getHt() : height)
                            * 25.4
                            / 72);
        }
    }

    private static void mm(JsonNode actual, double size) {
        require(
                actual.isNumber()
                        && actual.asDouble()
                                == Math.max(1, Math.min(500, Math.round(size * 100) / 100.0)),
                422,
                "WORKBOOK_LAYOUT");
    }

    public List<Mapping> mappings(String structure) {
        var a = actor();
        return db.query(
                """
                with recent as (
                  select proof from ab_report_workbook_archive
                  where tenant_id=? and env_id=? and member_id=? and structure=?
                  and jsonb_path_exists(proof,'$.sheets[*].checks[*].field')
                  order by created_at desc,archive_id desc limit 1
                )
                select n-1,c->>'ref',c->>'field',c->>'fieldType' from recent,
                  jsonb_array_elements(proof->'sheets') with ordinality s(sheet,n),
                  jsonb_array_elements(sheet->'checks') c
                where c->>'field' is not null limit 128
                """,
                (r, i) -> new Mapping(r.getInt(1), r.getString(2), r.getString(3), r.getString(4)),
                a.tenantId(),
                env(a),
                a.memberId(),
                structure);
    }

    public Map<String, Expected> verify(JsonNode proof, JsonNode candidate) {
        var a = actor();
        require(proof.path("archive").asText().matches("[0-9a-f-]{36}"), 422, "WORKBOOK_ARCHIVE");
        var originals =
                db.query(
                        """
                select original from ab_report_workbook_archive
                where tenant_id=? and env_id=? and archive_id::text=? and digest=? and proof=?::jsonb
                """,
                        (r, i) -> r.getBytes(1),
                        a.tenantId(),
                        env(a),
                        proof.path("archive").asText(),
                        proof.path("digest").asText(),
                        proof.toString());
        require(
                originals.size() == 1
                        && hash(originals.getFirst()).equals(proof.path("digest").asText()),
                422,
                "WORKBOOK_ARCHIVE");
        return validate(originals.getFirst(), proof, candidate);
    }

    Map<String, JsonNode> parameters(JsonNode proof) {
        var params = new LinkedHashMap<String, JsonNode>();
        for (var p : proof.path("inputs"))
            require(
                    params.put(
                                    p.path("id").asText(),
                                    security.parse(p.path("value").asText(), JsonNode.class))
                            == null,
                    422,
                    "WORKBOOK_INPUT");
        return params;
    }
}

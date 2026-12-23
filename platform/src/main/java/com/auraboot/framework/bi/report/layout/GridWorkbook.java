package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.*;

import org.apache.poi.ss.usermodel.*;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.*;

import java.awt.Color;
import java.io.*;
import java.math.BigDecimal;
import java.util.*;

public final class GridWorkbook {
    private GridWorkbook() {}

    private static void shape(
            XSSFSheet sheet,
            int col,
            int row,
            double x,
            double y,
            double width,
            double height,
            String color,
            int type) {
        if (width <= 0) return;
        var anchor =
                new XSSFClientAnchor(
                        (int) (x * 36000),
                        (int) (y * 36000),
                        (int) ((x + width) * 36000),
                        (int) ((y + height) * 36000),
                        col,
                        row,
                        col,
                        row);
        var shape = sheet.createDrawingPatriarch().createSimpleShape(anchor);
        shape.setShapeType(type);
        shape.setNoFill(false);
        var rgb = Color.decode(color);
        shape.setFillColor(rgb.getRed(), rgb.getGreen(), rgb.getBlue());
        // POI emits an empty prstDash enum for setLineStyle(-1).
        var props = shape.getCTShape().getSpPr();
        if (props.isSetLn()) props.unsetLn();
        props.addNewLn().addNewNoFill();
    }

    private static void marks(XSSFSheet sheet, int row, Box box, double w, double h) {
        var m = box.ink().marks();
        if (m == null) return;
        if (m.bar() != null)
            shape(
                    sheet,
                    box.x(),
                    row,
                    .5 + (w - 1) * m.start(),
                    h - 1.55,
                    (w - 1) * (m.end() - m.start()),
                    1.2,
                    m.bar(),
                    ShapeTypes.RECT);
        if (m.icon() != null)
            shape(
                    sheet,
                    box.x(),
                    row,
                    .6,
                    h / 2 - 1.4,
                    2.8,
                    2.8,
                    m.tint(),
                    switch (m.icon()) {
                        case "up" -> ShapeTypes.UP_ARROW;
                        case "down" -> ShapeTypes.DOWN_ARROW;
                        case "flat" -> ShapeTypes.RIGHT_ARROW;
                        default -> ShapeTypes.ELLIPSE;
                    });
    }

    private record Style(
            String align, String format, boolean bold, double size, String fill, String color) {}

    private static XSSFCellStyle style(XSSFWorkbook book, Style key) {
        require(book.getNumCellStyles() < 4096, "STYLE_LIMIT");
        var style = book.createCellStyle();
        var font = book.createFont();
        font.setFontName("Noto Sans SC");
        font.setFontHeight(key.size);
        font.setBold(key.bold);
        font.setColor(new XSSFColor(Color.decode(key.color), null));
        style.setFont(font);
        style.setFillForegroundColor(new XSSFColor(Color.decode(key.fill), null));
        style.setFillPattern(FillPatternType.SOLID_FOREGROUND);
        style.setAlignment(HorizontalAlignment.valueOf(key.align.toUpperCase(Locale.ROOT)));
        style.setVerticalAlignment(VerticalAlignment.CENTER);
        style.setWrapText(true);
        style.setBorderBottom(BorderStyle.THIN);
        if (!key.format.isBlank())
            style.setDataFormat(book.createDataFormat().getFormat(key.format));
        return style;
    }

    // Excel General drops trailing zeros. Preserve the sealed scale without
    // turning numbers into labels. A tie under half-even needs an exception:
    // Excel always rounds halves away from zero. Scope it to the original
    // value so that subsequent edits still use the ordinary number format.
    static String numberFormat(String pattern, BigDecimal raw, String display) {
        if (pattern.isBlank()) {
            int places = raw.scale();
            return places > 0 && places <= 30 ? "0." + "0".repeat(places) : pattern;
        }
        boolean percent = pattern.endsWith("%");
        int dot = pattern.indexOf('.');
        int places = dot < 0 ? 0 : pattern.length() - dot - 1 - (percent ? 1 : 0);
        var value = (percent ? raw.movePointRight(2) : raw).stripTrailingZeros();
        if (value.scale() != places + 1 || value.precision() > 15 || raw.scale() > 30)
            return pattern;
        var even = value.setScale(places, java.math.RoundingMode.HALF_EVEN);
        if (even.equals(value.setScale(places, java.math.RoundingMode.HALF_UP))) return pattern;
        var formatter =
                new java.text.DecimalFormat(
                        pattern, java.text.DecimalFormatSymbols.getInstance(Locale.ROOT));
        if (!formatter.format(raw).equals(display)) return pattern;
        return "[=" + raw.stripTrailingZeros().toPlainString() + "]\"" + display + "\";" + pattern;
    }

    // Excel stores only fifteen significant digits. Never shorten source
    // literals. For a derived measure, retain all fifteen digits only if they
    // reproduce the sealed result at the requested display scale.
    static Double excelNumber(BigDecimal raw, String roundedMetric) {
        var value = raw.stripTrailingZeros();
        var number = value.doubleValue();
        if (!Double.isFinite(number)) return null;
        if (value.precision() <= 15 && BigDecimal.valueOf(number).compareTo(value) == 0)
            return number;
        if (roundedMetric == null) return null;
        var target = new BigDecimal(roundedMetric);
        var candidate = value.round(new java.math.MathContext(15, java.math.RoundingMode.HALF_UP));
        if (!candidate.setScale(target.scale(), java.math.RoundingMode.HALF_UP).equals(target))
            candidate = target;
        if (candidate.stripTrailingZeros().precision() > 15
                || !Double.isFinite(candidate.doubleValue())
                || BigDecimal.valueOf(candidate.doubleValue()).compareTo(candidate) != 0)
            return null;
        return candidate.doubleValue();
    }

    private static void labels(HeaderFooter band, List<Label> labels) {
        for (var l : labels) {
            // Terminate the size with a font command so a leading page
            // number cannot turn a nine-point footer into e.g. 91 points.
            var text = "&09&\"Noto Sans SC,Regular\"" + l.text().replace("&", "&&");
            switch (l.align()) {
                case "center" -> band.setCenter(text);
                case "right" -> band.setRight(text);
                default -> band.setLeft(text);
            }
        }
    }

    private static short size(Plan p) {
        int mm = (int) Math.round(Math.min(p.width(), p.height()));
        return switch (mm) {
            case 297 -> PrintSetup.A3_PAPERSIZE;
            case 148 -> PrintSetup.A5_PAPERSIZE;
            case 216 ->
                    Math.max(p.width(), p.height()) > 300
                            ? PrintSetup.LEGAL_PAPERSIZE
                            : PrintSetup.LETTER_PAPERSIZE;
            default -> PrintSetup.A4_PAPERSIZE;
        };
    }

    private static void picture(
            XSSFWorkbook book, XSSFSheet sheet, String png, int first, int after, int columns) {
        int image = book.addPicture(Base64.getDecoder().decode(png), Workbook.PICTURE_TYPE_PNG);
        sheet.createDrawingPatriarch()
                .createPicture(new XSSFClientAnchor(0, 0, 0, 0, 0, first, columns, after), image);
    }

    public static byte[] render(Plan bookPlan) throws IOException {
        return render(bookPlan, null);
    }

    public static byte[] render(Plan bookPlan, String watermark) throws IOException {
        try (var book = new XSSFWorkbook();
                var bytes = new ByteArrayOutputStream()) {
            // POI creates the base XF but omits its built-in Normal name.
            // The lite schemas omit CTCellStyles. Add the name without changing
            // font zero (the reference width for Excel column measurements).
            var sheetStyles = book.getStylesSource().getCTStylesheet();
            String ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
            try (var cursor = sheetStyles.newCursor()) {
                cursor.toEndToken();
                cursor.beginElement("cellStyles", ns);
                cursor.insertAttributeWithValue("count", "1");
                cursor.beginElement("cellStyle", ns);
                cursor.insertAttributeWithValue("name", "Normal");
                cursor.insertAttributeWithValue("xfId", "0");
                cursor.insertAttributeWithValue("builtinId", "0");
            }
            Map<Style, XSSFCellStyle> styles = new HashMap<>();
            var summary = book.createCellStyle();
            var summaryFont = book.createFont();
            summaryFont.setFontName("Noto Sans SC");
            summaryFont.setFontHeightInPoints((short) 9);
            summaryFont.setBold(true);
            summary.setFont(summaryFont);
            summary.setAlignment(HorizontalAlignment.RIGHT);
            var pages = new ArrayList<>(bookPlan.pages());
            var formulas = new WorkbookFormulas();
            var charts = new WorkbookCharts();
            for (int pageIndex = 0; pageIndex < pages.size(); pageIndex++) {
                var page = pages.get(pageIndex);
                var plan = BookLayout.paper(bookPlan, page);
                String label =
                        page.frame() != null
                                ? page.frame().name()
                                : pageIndex < bookPlan.pages().size()
                                        ? "Page " + page.number()
                                        : "Detail " + (pageIndex + 1);
                if (page.frame() == null) while (book.getSheet(label) != null) label = "_" + label;
                var sheet = book.createSheet(label);
                sheet.setFitToPage(true);
                var setup = sheet.getPrintSetup();
                setup.setPaperSize(size(plan));
                setup.setLandscape(plan.width() > plan.height());
                setup.setFitWidth((short) 1);
                setup.setFitHeight((short) 1);
                sheet.setMargin(PageMargin.LEFT, plan.left() / 25.4);
                sheet.setMargin(PageMargin.RIGHT, plan.right() / 25.4);
                sheet.setMargin(PageMargin.TOP, (plan.top() + plan.headerHeight()) / 25.4);
                sheet.setMargin(PageMargin.BOTTOM, (plan.bottom() + plan.footerHeight()) / 25.4);
                sheet.setMargin(PageMargin.HEADER, plan.top() / 25.4);
                sheet.setMargin(PageMargin.FOOTER, plan.bottom() / 25.4);
                labels(sheet.getHeader(), page.header());
                labels(sheet.getFooter(), page.footer());
                if (watermark != null)
                    sheet.getFooter().setRight(sheet.getFooter().getRight() + " " + watermark);
                if (plan.repeat() > 0) {
                    sheet.setRepeatingRows(new CellRangeAddress(0, plan.repeat() - 1, -1, -1));
                    if (page.frame() == null) sheet.createFreezePane(0, plan.repeat());
                }
                for (int i = 0; i < page.widths().size(); i++)
                    sheet.setColumnWidth(
                            i,
                            (int)
                                    Math.min(
                                            255 * 256,
                                            Math.ceil(page.widths().get(i) * 96 / 25.4 / 7 * 256)));
                if (page.frame() != null)
                    sheet.createFreezePane(page.frame().frozenColumns(), page.frame().frozenRows());
                int i = 0;
                for (var line : page.lines()) {
                    if (line.png() != null)
                        picture(book, sheet, line.png(), i, i + 1, page.widths().size());
                    var row = sheet.createRow(i);
                    row.setHeightInPoints((float) (line.height() * PrintMetrics.PT));
                    for (var box : line.boxes()) {
                        if (box.child() != null) {
                            require(pages.size() < 1000, "CHILD_SHEETS");
                            pages.add(box.child().pages().getFirst());
                        }
                        var cell = row.createCell(box.x());
                        charts.register(box, cell);
                        var ink = box.ink();
                        if (ink.marks() != null) {
                            double width = 0, height = 0;
                            for (int j = 0; j < box.colspan(); j++)
                                width += page.widths().get(box.x() + j);
                            for (int j = 0; j < box.rowspan(); j++)
                                height += page.lines().get(i + j).height();
                            marks(sheet, i, box, width, height);
                        }
                        var exact = ink.numeric() ? new BigDecimal(box.raw()) : null;
                        var key =
                                new Style(
                                        ink.align(),
                                        exact == null
                                                ? ink.format()
                                                : numberFormat(ink.format(), exact, ink.text()),
                                        ink.bold(),
                                        ink.size(),
                                        ink.fill(),
                                        ink.color());
                        cell.setCellStyle(styles.computeIfAbsent(key, k -> style(book, k)));
                        if (exact != null) {
                            var number = excelNumber(exact, ink.roundedMetric());
                            if (number != null) cell.setCellValue(number);
                            else
                                cell.setCellValue(
                                        ink.roundedMetric() == null ? box.raw() : ink.text());
                        } else if (box.raw() != null)
                            cell.setCellValue(box.child() == null ? ink.text() : box.raw());
                        if (page.frame() != null) formulas.register(page.frame(), box, cell);
                        if (box.colspan() > 1 || box.rowspan() > 1)
                            sheet.addMergedRegionUnsafe(
                                    new CellRangeAddress(
                                            i,
                                            i + box.rowspan() - 1,
                                            box.x(),
                                            box.x() + box.colspan() - 1));
                    }
                    i++;
                }
                charts.collect(sheet, page);
                if (page.overlay() != null)
                    picture(book, sheet, page.overlay(), 0, i, page.widths().size());
                if (page.subtotal() != null) {
                    var row = sheet.createRow(i++);
                    var cell = row.createCell(0);
                    cell.setCellStyle(summary);
                    cell.setCellValue(
                            "承前 "
                                    + page.brought()
                                    + "    本页 "
                                    + page.subtotal()
                                    + "    累计 "
                                    + page.cumulative());
                    if (page.widths().size() > 1)
                        sheet.addMergedRegionUnsafe(
                                new CellRangeAddress(i - 1, i - 1, 0, page.widths().size() - 1));
                }
                book.setPrintArea(pageIndex, 0, page.widths().size() - 1, 0, Math.max(0, i - 1));
            }
            formulas.write(book);
            charts.write(book);
            book.write(bytes);
            return bytes.toByteArray();
        }
    }
}

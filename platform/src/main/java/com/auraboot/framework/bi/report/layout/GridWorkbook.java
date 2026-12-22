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

    private static void labels(HeaderFooter band, List<Label> labels) {
        for (var l : labels) {
            var text = l.text().replace("&", "&&");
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
            Map<Style, XSSFCellStyle> styles = new HashMap<>();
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
                        var key =
                                new Style(
                                        ink.align(),
                                        ink.format(),
                                        ink.bold(),
                                        ink.size(),
                                        ink.fill(),
                                        ink.color());
                        cell.setCellStyle(styles.computeIfAbsent(key, k -> style(book, k)));
                        if (ink.numeric()) {
                            var exact = new BigDecimal(box.raw());
                            // Preserve a computed percentage as a number when Excel will display
                            // the same rounded result. Keep the exact-value guard for source data.
                            boolean percent =
                                    page.frame() != null
                                            && page.frame().formulas().containsKey(box.id())
                                            && ink.format() != null
                                            && ink.format().endsWith("%")
                                            && Double.isFinite(exact.doubleValue())
                                            && Math.abs(exact.doubleValue()) < 1E13
                                            && new java.text.DecimalFormat(ink.format())
                                                    .format(exact)
                                                    .equals(
                                                            new java.text.DecimalFormat(
                                                                            ink.format())
                                                                    .format(exact.doubleValue()));
                            if (percent
                                    || exact.precision() <= 15
                                            && Double.isFinite(exact.doubleValue())
                                            && BigDecimal.valueOf(exact.doubleValue())
                                                            .compareTo(exact)
                                                    == 0) cell.setCellValue(exact.doubleValue());
                            else cell.setCellValue(box.raw());
                        } else if (box.raw() != null) cell.setCellValue(box.child() == null ? ink.text() : box.raw());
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
                    row.createCell(0)
                            .setCellValue(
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

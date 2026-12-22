package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.*;
import static com.auraboot.framework.bi.report.layout.PrintMetrics.PT;

import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDType0Font;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.PDDocumentOutline;
import org.apache.pdfbox.pdmodel.interactive.documentnavigation.outline.PDOutlineItem;

import java.awt.Color;
import java.io.*;
import java.util.*;

/** Draw only measured boxes. The renderer never repaginates. */
public final class GridPdf {
    private Plan plan;
    private final PDType0Font normal, bold;

    private GridPdf(PDDocument doc, Plan plan) throws IOException {
        this.plan = plan;
        normal = font(doc, "Regular");
        bold = font(doc, "Bold");
    }

    private static PDType0Font font(PDDocument doc, String weight) throws IOException {
        try (var in = GridPdf.class.getResourceAsStream(PrintMetrics.FONT + weight + ".ttf")) {
            if (in == null) throw new IOException("Report font missing");
            return PDType0Font.load(doc, in, true);
        }
    }

    private static float pt(double mm) {
        return (float) (mm * PT);
    }

    private void text(
            PDPageContentStream stream,
            String text,
            double left,
            double top,
            double width,
            double size,
            boolean strong,
            String align,
            String color)
            throws IOException {
        var font = strong ? bold : normal;
        double step = Math.max(4.5, size * 1.3 / PT);
        stream.setNonStrokingColor(Color.decode(color));
        for (String part : text.split("\n", -1)) {
            double length = font.getStringWidth(part) * size / 1000 / PT;
            require(length <= width + 0.2, "TEXT_OVERFLOW");
            double pad =
                    switch (align) {
                        case "right" -> width - length;
                        case "center" -> (width - length) / 2;
                        default -> 0;
                    };
            if (!part.isEmpty()) {
                stream.beginText();
                stream.setFont(font, (float) size);
                stream.newLineAtOffset(pt(left + pad), pt(plan.height() - top - size / PT));
                stream.showText(part);
                stream.endText();
            }
            top += step;
        }
    }

    private void band(PDPageContentStream stream, List<Label> labels, double y, double width)
            throws IOException {
        for (var item : labels)
            text(stream, item.text(), plan.left(), y + 1, width, 9, false, item.align(), "#374151");
    }

    private void draw(PDDocument doc, Page page) throws IOException {
        var sheet = new PDPage(new PDRectangle(pt(plan.width()), pt(plan.height())));
        doc.addPage(sheet);
        var xs = new double[page.widths().size() + 1];
        for (int i = 1; i < xs.length; i++) xs[i] = xs[i - 1] + page.widths().get(i - 1);
        var ys = new double[page.lines().size() + 1];
        for (int i = 1; i < ys.length; i++) ys[i] = ys[i - 1] + page.lines().get(i - 1).height();
        double width = xs[xs.length - 1];
        try (var stream = new PDPageContentStream(doc, sheet)) {
            if (plan.imprint() != null) {
                var form = plan.imprint();
                if (form.printImage() && form.png() != null) {
                    var image =
                            org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject
                                    .createFromByteArray(
                                            doc,
                                            Base64.getDecoder().decode(form.png()),
                                            "stationery");
                    stream.drawImage(image, 0, 0, pt(plan.width()), pt(plan.height()));
                }
                for (var field : form.fields()) {
                    var ink = field.ink();
                    text(
                            stream,
                            ink.text(),
                            field.x() + .9,
                            field.y() + (field.height() - ink.height()) / 2 + 1,
                            field.width() - 1.8,
                            ink.size(),
                            ink.bold(),
                            ink.align(),
                            ink.color());
                }
                return;
            }
            band(stream, page.header(), plan.top(), width);
            band(stream, page.footer(), plan.height() - plan.bottom() - plan.footerHeight(), width);
            double y = plan.top() + plan.headerHeight();
            stream.setLineWidth(.35f);
            stream.setStrokingColor(new Color(166, 181, 200));
            cells(doc, stream, page, plan.left(), y);
            if (page.overlay() != null)
                picture(
                        doc,
                        stream,
                        page.overlay(),
                        y,
                        width,
                        plan.height() - y - plan.bottom() - plan.footerHeight());
            if (page.subtotal() != null)
                text(
                        stream,
                        "承前 "
                                + page.brought()
                                + "    本页 "
                                + page.subtotal()
                                + "    累计 "
                                + page.cumulative(),
                        plan.left(),
                        y + ys[ys.length - 1] + 2,
                        width,
                        9,
                        true,
                        "right",
                        "#203D68");
        }
    }

    private void cells(PDDocument doc, PDPageContentStream stream, Page page, double left, double y)
            throws IOException {
        var xs = new double[page.widths().size() + 1];
        for (int i = 1; i < xs.length; i++) xs[i] = xs[i - 1] + page.widths().get(i - 1);
        var ys = new double[page.lines().size() + 1];
        for (int i = 1; i < ys.length; i++) ys[i] = ys[i - 1] + page.lines().get(i - 1).height();
        double width = xs[xs.length - 1];
        for (int i = 0; i < page.lines().size(); i++) {
            var line = page.lines().get(i);
            if (line.png() != null)
                picture(doc, stream, line.png(), y + ys[i], width, line.height());
            for (var b : line.boxes()) {
                var ink = b.ink();
                double x = left + xs[b.x()], w = xs[b.x() + b.colspan()] - xs[b.x()];
                double h = ys[i + b.rowspan()] - ys[i];
                stream.setNonStrokingColor(Color.decode(ink.fill()));
                stream.addRect(pt(x), pt(plan.height() - y - ys[i] - h), pt(w), pt(h));
                stream.fillAndStroke();
                var marks = ink.marks();
                if (marks != null) {
                    if (marks.bar() != null && marks.end() > marks.start()) {
                        stream.setNonStrokingColor(Color.decode(marks.bar()));
                        stream.addRect(
                                pt(x + .5 + (w - 1) * marks.start()),
                                pt(plan.height() - y - ys[i] - h + .35),
                                pt((w - 1) * (marks.end() - marks.start())),
                                pt(1.2));
                        stream.fill();
                    }
                    if (marks.icon() != null) {
                        stream.setNonStrokingColor(Color.decode(marks.tint()));
                        double cx = x + 2.25, cy = plan.height() - y - ys[i] - h / 2;
                        if ("light".equals(marks.icon())) {
                            for (int j = 0; j < 24; j++) {
                                double angle = j * Math.PI / 12;
                                float u = pt(cx + 1.4 * Math.cos(angle)),
                                        v = pt(cy + 1.4 * Math.sin(angle));
                                if (j == 0) stream.moveTo(u, v);
                                else stream.lineTo(u, v);
                            }
                        } else {
                            int sign = "down".equals(marks.icon()) ? -1 : 1;
                            boolean flat = "flat".equals(marks.icon());
                            for (int j = 0; j < 3; j++) {
                                double a = j == 0 ? 1.5 : -1.5,
                                        wing = j == 0 ? 0 : j == 1 ? -1.4 : 1.4;
                                float u = pt(cx + (flat ? a : wing)),
                                        v = pt(cy + (flat ? wing : a * sign));
                                if (j == 0) stream.moveTo(u, v);
                                else stream.lineTo(u, v);
                            }
                        }
                        stream.closePath();
                        stream.fill();
                        x += 4;
                        w -= 4;
                    }
                }
                if (b.child() != null) {
                    var inner = b.child().pages().getFirst();
                    double scale =
                            Math.min(
                                    1,
                                    w
                                            / inner.widths().stream()
                                                    .mapToDouble(Double::doubleValue)
                                                    .sum());
                    stream.saveGraphicsState();
                    stream.transform(
                            new org.apache.pdfbox.util.Matrix(
                                    (float) scale,
                                    0,
                                    0,
                                    (float) scale,
                                    pt(x),
                                    pt(plan.height() * (1 - scale) - y - ys[i])));
                    cells(doc, stream, inner, 0, 0);
                    stream.restoreGraphicsState();
                    continue;
                }
                text(
                        stream,
                        ink.text(),
                        x + .9,
                        y + ys[i] + (h - ink.height()) / 2 + 1,
                        w - 1.8,
                        ink.size(),
                        ink.bold(),
                        ink.align(),
                        ink.color());
            }
        }
        for (var item : GridArtwork.ordered(page)) {
            int i = item.row(), x = item.col();
            var f = item.figure();
            var image =
                    org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject.createFromByteArray(
                            doc, Base64.getDecoder().decode(f.png()), "grid");
            stream.drawImage(
                    image,
                    pt(left + xs[x]),
                    pt(plan.height() - y - ys[i + f.rows()]),
                    pt(xs[x + f.columns()] - xs[x]),
                    pt(ys[i + f.rows()] - ys[i]));
        }
    }

    private void picture(
            PDDocument doc,
            PDPageContentStream stream,
            String png,
            double y,
            double width,
            double height)
            throws IOException {
        var image =
                org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject.createFromByteArray(
                        doc, java.util.Base64.getDecoder().decode(png), "block");
        stream.drawImage(
                image, pt(plan.left()), pt(plan.height() - y - height), pt(width), pt(height));
    }

    public static byte[] render(Plan plan) throws IOException {
        return renderBatch(List.of(plan));
    }

    public static byte[] renderBatch(List<Plan> plans) throws IOException {
        return renderBatch(plans, null);
    }

    public static byte[] renderBatch(List<Plan> plans, String watermark) throws IOException {
        int total = plans.stream().mapToInt(p -> p.pages().size()).sum();
        try (var doc = new PDDocument();
                var bytes = new ByteArrayOutputStream()) {
            var renderer = new GridPdf(doc, plans.getFirst());
            var outline = new PDDocumentOutline();
            doc.getDocumentCatalog().setDocumentOutline(outline);
            for (var plan : plans)
                for (var page : plan.pages()) {
                    renderer.plan = BookLayout.paper(plan, page);
                    renderer.draw(doc, page);
                    if (watermark != null) {
                        var sheet = doc.getPage(doc.getNumberOfPages() - 1);
                        try (var stream =
                                new PDPageContentStream(
                                        doc,
                                        sheet,
                                        PDPageContentStream.AppendMode.APPEND,
                                        true,
                                        true)) {
                            var box = sheet.getMediaBox();
                            var opacity =
                                    new org.apache.pdfbox.pdmodel.graphics.state
                                            .PDExtendedGraphicsState();
                            opacity.setNonStrokingAlphaConstant(0.15f);
                            stream.setGraphicsStateParameters(opacity);
                            stream.beginText();
                            float size =
                                    Math.min(
                                            24f,
                                            box.getWidth()
                                                    * 750f
                                                    / renderer.normal.getStringWidth(watermark));
                            stream.setFont(renderer.normal, size);
                            stream.setTextMatrix(
                                    org.apache.pdfbox.util.Matrix.getRotateInstance(
                                            Math.PI / 6,
                                            box.getWidth() * .16f,
                                            box.getHeight() * .34f));
                            stream.showText(watermark);
                            stream.endText();
                        }
                    }
                    var mark = new PDOutlineItem();
                    mark.setTitle(
                            (page.frame() == null ? "" : page.frame().name() + " · ")
                                    + doc.getNumberOfPages()
                                    + " / "
                                    + total);
                    mark.setDestination(doc.getPage(doc.getNumberOfPages() - 1));
                    outline.addLast(mark);
                }
            doc.save(bytes);
            return bytes.toByteArray();
        }
    }
}

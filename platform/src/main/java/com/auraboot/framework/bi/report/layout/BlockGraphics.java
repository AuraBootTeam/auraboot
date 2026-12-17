package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.google.zxing.*;

import java.awt.*;
import java.awt.geom.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.math.BigDecimal;
import java.util.*;
import java.util.List;
import java.util.function.Consumer;

import javax.imageio.ImageIO;

/** Bounded server-rendered artwork. No remote sources or browser scripts. */
final class BlockGraphics {
    private int budget = 24000000;

    private String draw(int w, int h, Consumer<Graphics2D> painter) {
        require(
                w > 0 && h > 0 && w <= 4096 && h <= 4096 && (budget -= w * h) >= 0,
                "GRAPHICS_LIMIT");
        var image = new BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB);
        var g = image.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            g.setFont(PrintMetrics.FONTS.get(false).deriveFont(16f));
            painter.accept(g);
            var bytes = new ByteArrayOutputStream();
            ImageIO.write(image, "png", bytes);
            return Base64.getEncoder().encodeToString(bytes.toByteArray());
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } finally {
            g.dispose();
        }
    }

    String watermark(JsonNode b, double width, double height) {
        int w = (int) (4 * width), h = (int) (4 * height);
        return draw(
                w,
                h,
                g -> {
                    g.translate(w / 2, h / 2);
                    g.rotate(Math.toRadians(b.path("degrees").asDouble()));
                    g.setColor(new Color(38, 62, 100, (int) (255 * b.path("opacity").asDouble())));
                    String text = b.path("text").asText();
                    g.setFont(g.getFont().deriveFont(60f));
                    int size = g.getFontMetrics().stringWidth(text);
                    if (size > w * .8)
                        g.setFont(g.getFont().deriveFont((float) (48 * w / (double) size)));
                    g.drawString(text, -g.getFontMetrics().stringWidth(text) / 2, 0);
                });
    }

    String barcode(JsonNode b, String value, double width, double height) {
        int w = (int) (width * 10),
                h = (int) (height * 10),
                target = (int) (10 * b.path("widthMm").asDouble());
        require(target <= w && value.length() <= 512, "BARCODE_SIZE");
        BarcodeFormat fmt =
                switch (b.path("symbology").asText()) {
                    case "qr" -> BarcodeFormat.QR_CODE;
                    case "code39" -> BarcodeFormat.CODE_39;
                    case "ean13" -> BarcodeFormat.EAN_13;
                    case "ean8" -> BarcodeFormat.EAN_8;
                    case "upc" -> BarcodeFormat.UPC_A;
                    case "itf14" -> BarcodeFormat.ITF;
                    default -> BarcodeFormat.CODE_128;
                };
        if (fmt == BarcodeFormat.ITF) require(value.matches("[0-9]{14}"), "BARCODE_VALUE");
        return draw(
                w,
                h,
                g -> {
                    try {
                        var bits =
                                new MultiFormatWriter()
                                        .encode(
                                                value,
                                                fmt,
                                                target,
                                                h,
                                                Map.of(EncodeHintType.CHARACTER_SET, "UTF-8"));
                        require(bits.getWidth() <= target && bits.getHeight() <= h, "BARCODE_SIZE");
                        g.setColor(Color.BLACK);
                        for (int y = 0; y < bits.getHeight(); y++)
                            for (int x = 0; x < bits.getWidth(); x++)
                                if (bits.get(x, y)) g.fillRect(x + (w - target) / 2, y, 1, 1);
                    } catch (WriterException | IllegalArgumentException e) {
                        require(false, "BARCODE_VALUE");
                    }
                });
    }

    String chart(
            JsonNode block,
            List<String> labels,
            List<Map<String, BigDecimal>> values,
            Map<String, JsonNode> measures,
            double width,
            double height) {
        int w = (int) (width * 6), h = (int) (height * 6);
        var series = block.path("series");
        boolean horizontal = "horizontalBar".equals(block.path("shape").asText());
        boolean pie = Set.of("pie", "donut").contains(block.path("shape").asText());
        require(
                h >= 140
                        && w >= 320
                        && series.size() > 0
                        && series.size() <= 12
                        && labels.size() <= 80,
                "CHART_SIZE");
        double[] lo = {0, 0}, hi = {0, 0};
        for (var s : series) {
            int a = axis(s);
            for (var row : values) {
                var value = row.get(s.path("measure").asText());
                if (value == null) continue;
                double v = value.doubleValue();
                require(Double.isFinite(v), "CHART_VALUE");
                lo[a] = Math.min(lo[a], v);
                hi[a] = Math.max(hi[a], v);
            }
        }
        return draw(
                w,
                h,
                g -> {
                    g.setColor(Color.WHITE);
                    g.fillRect(0, 0, w, h);
                    if (pie) {
                        require(
                                series.size() == 1
                                        && lo[0] >= 0
                                        && lo[1] >= 0
                                        && labels.size() * 24 <= h - 10,
                                "PIE_SIZE");
                        var key = series.get(0).path("measure").asText();
                        double sum =
                                values.stream()
                                        .map(v -> v.get(key))
                                        .filter(Objects::nonNull)
                                        .mapToDouble(BigDecimal::doubleValue)
                                        .sum();
                        require(sum > 0, "PIE_TOTAL");
                        int d = Math.min(w / 2, h - 24);
                        double angle = 90;
                        for (int i = 0; i < labels.size(); i++) {
                            double fraction =
                                    Optional.ofNullable(values.get(i).get(key))
                                                    .orElse(BigDecimal.ZERO)
                                                    .doubleValue()
                                            / sum;
                            g.setColor(Color.getHSBColor((.6f + i * .618f) % 1, .68f, .83f));
                            g.fill(
                                    new Arc2D.Double(
                                            20, 10, d, d, angle, -360 * fraction, Arc2D.PIE));
                            angle -= 360 * fraction;
                            g.fillRect(w / 2 + 20, 12 + i * 24, 14, 14);
                            g.setColor(Color.DARK_GRAY);
                            g.drawString(
                                    labels.get(i)
                                            + "  "
                                            + String.format(Locale.ROOT, "%.1f%%", 100 * fraction),
                                    w / 2 + 42,
                                    25 + i * 24);
                        }
                        if ("donut".equals(block.path("shape").asText())) {
                            g.setColor(Color.WHITE);
                            g.fillOval(20 + d / 4, 10 + d / 4, d / 2, d / 2);
                        }
                        return;
                    }
                    int top = block.path("legend").asBoolean() ? 46 : 15,
                            left = 110,
                            pw = w - 220,
                            ph = h - top - 40;
                    double step = (horizontal ? ph : pw) / (double) labels.size();
                    require(step >= 10, "CHART_DENSITY");
                    for (int a = 0; a < 2; a++) if (hi[a] == lo[a]) hi[a] = lo[a] + 1;
                    for (int i = 0; i <= 4; i++) {
                        int y = top + i * ph / 4;
                        g.setColor(new Color(225, 231, 241));
                        g.drawLine(left, y, left + pw, y);
                        g.setColor(Color.DARK_GRAY);
                        if (!horizontal)
                            for (int a = 0; a < 2; a++) {
                                if (a == 1 && !hasRight(series)) continue;
                                g.drawString(
                                        tick(hi[a] - (hi[a] - lo[a]) * i / 4),
                                        a == 0 ? 8 : w - 98,
                                        y + 5);
                            }
                        else
                            g.drawString(
                                    tick(lo[0] + (hi[0] - lo[0]) * i / 4),
                                    left + pw * i / 4 - 14,
                                    h - 10);
                    }
                    for (int i = 0; i < labels.size(); i++) {
                        int pos = (int) ((i + .5) * step);
                        String name = labels.get(i);
                        if (horizontal) g.drawString(name, 6, top + pos + 5);
                        else if (i
                                        % Math.max(
                                                1,
                                                (int)
                                                        Math.ceil(
                                                                (g.getFontMetrics()
                                                                                        .stringWidth(
                                                                                                name)
                                                                                + 10)
                                                                        / step))
                                == 0)
                            g.drawString(
                                    name,
                                    left + pos - g.getFontMetrics().stringWidth(name) / 2,
                                    h - 12);
                    }
                    int legend = left;
                    for (int j = 0; j < series.size(); j++) {
                        var s = series.get(j);
                        int a = axis(s);
                        String key = s.path("measure").asText();
                        Color color = Color.decode(s.path("color").asText());
                        if (block.path("legend").asBoolean()) {
                            String title =
                                    measures.get(key).path("label").asText()
                                            + (a == 1 ? " (右)" : "");
                            g.setColor(color);
                            g.fillRect(legend, 10, 14, 14);
                            g.setColor(Color.DARK_GRAY);
                            g.drawString(title, legend + 20, 23);
                            legend += 50 + g.getFontMetrics().stringWidth(title);
                            require(legend < w + 30, "CHART_LEGEND");
                        }
                        g.setColor(color);
                        double base = -lo[a] / (hi[a] - lo[a]), bar = step * .68 / series.size();
                        double lastX = 0, lastY = 0;
                        boolean prev = false;
                        for (int i = 0; i < values.size(); i++) {
                            var value = values.get(i).get(key);
                            if (value == null) {
                                prev = false;
                                continue;
                            }
                            double pct = (value.doubleValue() - lo[a]) / (hi[a] - lo[a]);
                            double pos = (i + .16) * step + bar * j;
                            if (horizontal) {
                                require(a == 0, "HORIZONTAL_AXIS");
                                g.fill(
                                        new Rectangle2D.Double(
                                                left + pw * Math.min(base, pct),
                                                top + pos,
                                                pw * Math.abs(pct - base),
                                                bar));
                            } else if ("bar".equals(s.path("mark").asText()))
                                g.fill(
                                        new Rectangle2D.Double(
                                                left + pos,
                                                top + ph * (1 - Math.max(base, pct)),
                                                bar,
                                                ph * Math.abs(base - pct)));
                            else {
                                double x = left + step * (i + .5), y = top + ph * (1 - pct);
                                if (prev) {
                                    if ("area".equals(s.path("mark").asText())) {
                                        int zero = (int) (top + ph * (1 - base));
                                        g.setColor(
                                                new Color(
                                                        color.getRed(),
                                                        color.getGreen(),
                                                        color.getBlue(),
                                                        60));
                                        g.fillPolygon(
                                                new int[] {
                                                    (int) lastX, (int) x, (int) x, (int) lastX
                                                },
                                                new int[] {(int) lastY, (int) y, zero, zero},
                                                4);
                                        g.setColor(color);
                                    }
                                    g.setStroke(new BasicStroke(3));
                                    g.draw(new Line2D.Double(lastX, lastY, x, y));
                                }
                                g.fill(new Ellipse2D.Double(x - 5, y - 5, 10, 10));
                                lastX = x;
                                lastY = y;
                                prev = true;
                            }
                        }
                    }
                });
    }

    private static int axis(JsonNode s) {
        return "right".equals(s.path("axis").asText()) ? 1 : 0;
    }

    private static boolean hasRight(JsonNode series) {
        for (var s : series) if (axis(s) == 1) return true;
        return false;
    }

    private static String tick(double v) {
        return String.format(Locale.ROOT, "%.4g", v);
    }
}

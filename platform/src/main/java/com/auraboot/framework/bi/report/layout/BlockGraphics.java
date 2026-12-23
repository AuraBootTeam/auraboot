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

    String draw(int w, int h, Consumer<Graphics2D> painter) {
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

    static String title(JsonNode series, Map<String, JsonNode> measures) {
        return measures.get(series.path("measure").asText()).path("label").asText()
                + (axis(series) == 1 ? " (R)" : "");
    }

    private static PaperLayout.Scale scale(List<PaperLayout.PlotSeries> series, boolean right) {
        BigDecimal lo = BigDecimal.ZERO, hi = BigDecimal.ZERO;
        for (var s : series) {
            if ("right".equals(s.axis()) != right) continue;
            for (String value : s.values()) {
                if (value == null) continue;
                var number = new BigDecimal(value);
                require(Double.isFinite(number.doubleValue()), "CHART_VALUE");
                lo = lo.min(number);
                hi = hi.max(number);
            }
        }
        if (lo.compareTo(hi) == 0) hi = lo.add(BigDecimal.ONE);
        var step = hi.subtract(lo).divide(BigDecimal.valueOf(4));
        var ticks = new ArrayList<String>();
        for (int k = 0; k <= 4; k++) {
            var value = lo.add(step.multiply(BigDecimal.valueOf(k))).stripTrailingZeros();
            String label = value.toPlainString();
            ticks.add(label.length() <= 9 ? label : String.format(Locale.ROOT, "%.3e", value));
        }
        return new PaperLayout.Scale(lo.doubleValue(), hi.doubleValue(), List.copyOf(ticks));
    }

    static PaperLayout.Plot plot(
            JsonNode block, List<String> labels, List<PaperLayout.PlotSeries> series) {
        String shape = block.path("shape").asText();
        boolean legend = block.path("legend").asBoolean();
        if (!Set.of("pie", "donut").contains(shape))
            return new PaperLayout.Plot(
                    shape,
                    series,
                    legend,
                    List.of(),
                    null,
                    Map.of("left", scale(series, false), "right", scale(series, true)));
        require(series.size() == 1, "PIE_SIZE");
        var s = series.getFirst();
        var numbers =
                s.values().stream()
                        .map(v -> v == null ? BigDecimal.ZERO : new BigDecimal(v))
                        .toList();
        BigDecimal total = numbers.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
        require(total.signum() > 0, "PIE_TOTAL");
        var slices = new ArrayList<PaperLayout.Sector>();
        var base = Color.decode(s.color());
        float hue = Color.RGBtoHSB(base.getRed(), base.getGreen(), base.getBlue(), null)[0];
        for (int i = 0; i < labels.size(); i++) {
            BigDecimal value = numbers.get(i);
            require(value.signum() >= 0, "PIE_SIZE");
            String share =
                    value.movePointRight(2)
                                    .divide(total, 1, java.math.RoundingMode.HALF_UP)
                                    .toPlainString()
                            + "%";
            String color =
                    i == 0
                            ? s.color()
                            : String.format(
                                    Locale.ROOT,
                                    "#%06X",
                                    Color.HSBtoRGB((hue + i * .618034f) % 1, .68f, .83f)
                                            & 0xffffff);
            var label = labels.get(i);
            if (label.codePointCount(0, label.length()) > 13)
                label = label.substring(0, label.offsetByCodePoints(0, 12)) + "…";
            slices.add(new PaperLayout.Sector(label, color, share));
        }
        return new PaperLayout.Plot(
                shape,
                series,
                legend,
                List.copyOf(slices),
                total.stripTrailingZeros().toPlainString(),
                Map.of());
    }

    String chart(PaperLayout.Plot plot, List<String> labels, double width, double height) {
        int w = (int) (width * 6), h = (int) (height * 6);
        var series = plot.series();
        boolean horizontal = "horizontalBar".equals(plot.shape());
        boolean pie = Set.of("pie", "donut").contains(plot.shape());
        require(
                h >= 140
                        && w >= 320
                        && series.size() > 0
                        && series.size() <= 12
                        && labels.size() <= 80,
                "CHART_SIZE");
        require(labels.size() <= OutputPolicy.capacity(plot.shape(), plot.legend(), height, width),
                pie ? "PIE_SIZE" : "CHART_DENSITY");
        return draw(
                w,
                h,
                g -> {
                    g.setColor(Color.WHITE);
                    g.fillRect(0, 0, w, h);
                    if (pie) {
                        var total = new BigDecimal(plot.total());
                        int d = Math.min((plot.legend() ? w / 2 : w) - 32, h - 24);
                        int x = ((plot.legend() ? w / 2 : w) - d) / 2;
                        double angle = 90;
                        for (int i = 0; i < labels.size(); i++) {
                            var value = series.getFirst().values().get(i);
                            double fraction =
                                    value == null
                                            ? 0
                                            : new BigDecimal(value)
                                                    .divide(total, java.math.MathContext.DECIMAL64)
                                                    .doubleValue();
                            var slice = plot.slices().get(i);
                            g.setColor(Color.decode(slice.color()));
                            g.fill(
                                    new Arc2D.Double(
                                            x, 10, d, d, angle, -360 * fraction, Arc2D.PIE));
                            angle -= 360 * fraction;
                            if (!plot.legend()) continue;
                            g.fillRect(w / 2 + 20, 12 + i * 24, 14, 14);
                            g.setColor(Color.DARK_GRAY);
                            g.drawString(
                                    slice.label() + "  " + slice.share(), w / 2 + 42, 25 + i * 24);
                        }
                        if ("donut".equals(plot.shape())) {
                            g.setColor(Color.WHITE);
                            g.fillOval(x + d / 4, 10 + d / 4, d / 2, d / 2);
                            g.setColor(Color.DARK_GRAY);
                            int tw = g.getFontMetrics().stringWidth(plot.total());
                            if (tw > d * .42)
                                g.setFont(g.getFont().deriveFont((float) (16 * d * .42 / tw)));
                            g.drawString(
                                    plot.total(),
                                    x + (d - g.getFontMetrics().stringWidth(plot.total())) / 2,
                                    10 + d / 2 + g.getFontMetrics().getAscent() / 3);
                        }
                        return;
                    }
                    int top = plot.legend() ? 46 : 15, left = 110, pw = w - 220, ph = h - top - 40;
                    double step = (horizontal ? ph : pw) / (double) labels.size();
                    var leftScale = plot.scales().get("left");
                    var rightScale = plot.scales().get("right");
                    boolean dual = series.stream().anyMatch(s -> "right".equals(s.axis()));
                    long bars =
                            series.stream()
                                    .filter(s -> horizontal || "bar".equals(s.mark()))
                                    .count();
                    double bar = step * .68 / Math.max(1, bars);
                    int ordinal = 0;
                    for (int i = 0; i <= 4; i++) {
                        int y = top + i * ph / 4;
                        g.setColor(new Color(225, 231, 241));
                        g.drawLine(left, y, left + pw, y);
                        g.setColor(Color.DARK_GRAY);
                        if (!horizontal)
                            for (int a = 0; a < 2; a++) {
                                if (a == 1 && !dual) continue;
                                g.drawString(
                                        (a == 0 ? leftScale : rightScale).ticks().get(4 - i),
                                        a == 0 ? 8 : w - 98,
                                        y + 5);
                            }
                        else g.drawString(leftScale.ticks().get(i), left + pw * i / 4 - 14, h - 10);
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
                        boolean right = "right".equals(s.axis());
                        var scale = right ? rightScale : leftScale;
                        double range = scale.max() - scale.min();
                        int offset = horizontal || "bar".equals(s.mark()) ? ordinal++ : 0;
                        Color color = Color.decode(s.color());
                        if (plot.legend()) {
                            String title = s.label();
                            g.setColor(color);
                            g.fillRect(legend, 10, 14, 14);
                            g.setColor(Color.DARK_GRAY);
                            g.drawString(title, legend + 20, 23);
                            legend += 50 + g.getFontMetrics().stringWidth(title);
                            require(legend < w + 30, "CHART_LEGEND");
                        }
                        g.setColor(color);
                        double base = -scale.min() / range;
                        double lastX = 0, lastY = 0;
                        boolean prev = false;
                        for (int i = 0; i < s.values().size(); i++) {
                            var value = s.values().get(i);
                            if (value == null) {
                                prev = false;
                                continue;
                            }
                            double pct = (Double.parseDouble(value) - scale.min()) / range;
                            double pos = (i + .16) * step + bar * offset;
                            if (horizontal) {
                                require(!right, "HORIZONTAL_AXIS");
                                g.fill(
                                        new Rectangle2D.Double(
                                                left + pw * Math.min(base, pct),
                                                top + pos,
                                                pw * Math.abs(pct - base),
                                                bar));
                            } else if ("bar".equals(s.mark()))
                                g.fill(
                                        new Rectangle2D.Double(
                                                left + pos,
                                                top + ph * (1 - Math.max(base, pct)),
                                                bar,
                                                ph * Math.abs(base - pct)));
                            else {
                                double x = left + step * (i + .5), y = top + ph * (1 - pct);
                                if (prev) {
                                    if ("area".equals(s.mark())) {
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
}

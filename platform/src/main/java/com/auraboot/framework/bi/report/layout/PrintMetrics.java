package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.fasterxml.jackson.databind.JsonNode;

import java.awt.Font;
import java.awt.FontFormatException;
import java.awt.font.FontRenderContext;
import java.io.IOException;
import java.math.*;
import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.time.LocalDate;
import java.util.*;

/** All exporters consume the same formatted text and line breaks. */
final class PrintMetrics {
    static final double PT = 72.0 / 25.4;
    static final String FONT = "/fonts/report/NotoSansSC-";
    private static final FontRenderContext CONTEXT = new FontRenderContext(null, true, true);
    static final Map<Boolean, Font> FONTS = Map.of(true, load("Bold"), false, load("Regular"));
    private final ConditionalFormat conditions;
    private final Map<String, JsonNode> metrics = new HashMap<>();
    private final RoundingMode rounding;
    private final Locale locale;
    private int remaining = 8_000_000;

    PrintMetrics(JsonNode doc) {this(doc,List.of());}
    PrintMetrics(JsonNode doc,List<com.auraboot.framework.bi.report.dataset.ReportInstances.Cell> instances) {
        conditions=new ConditionalFormat(doc,instances);
        for (var metric : doc.path("measures"))
            metrics.put(metric.path("id").asText(), metric.path("format"));
        rounding =
                "halfEven".equals(doc.at("/policy/rounding").asText())
                        ? RoundingMode.HALF_EVEN
                        : RoundingMode.HALF_UP;
        locale = Locale.forLanguageTag(doc.at("/policy/locale").asText());
    }

    private static Font load(String weight) {
        try (var in = PrintMetrics.class.getResourceAsStream(FONT + weight + ".ttf")) {
            if (in == null) throw new IllegalStateException("Missing report font");
            return Font.createFont(Font.TRUETYPE_FONT, in);
        } catch (IOException | FontFormatException e) {
            throw new IllegalStateException("Report font", e);
        }
    }

    static boolean matches(BigDecimal number, JsonNode rule) {
        int cmp = number.compareTo(new BigDecimal(rule.path("value").asText()));
        return switch (rule.path("op").asText()) {
            case "gt" -> cmp > 0;
            case "ge" -> cmp >= 0;
            case "lt" -> cmp < 0;
            case "le" -> cmp <= 0;
            case "ne" -> cmp != 0;
            default -> cmp == 0;
        };
    }

    record Ink(
            String text,
            String style,
            double size,
            boolean bold,
            String align,
            String color,
            String fill,
            boolean numeric,
            String format,
            String roundedMetric,
            double height,ConditionalFormat.Marks marks) {}

    Ink ink(
            GridTracks.Positioned placed,
            double width,
            double scale,
            boolean header,
            boolean total) {
        var c = placed.template();
        var content = c.path("content");
        var kind = content.path("kind").asText();
        var raw = placed.value().value();
        boolean numeric =
                raw != null
                        && (!"formula".equals(kind) || raw.matches("-?[0-9]+(?:[.][0-9]+)?"))
                        && Set.of("number", "measure", "formula", "window", "detailAggregate")
                                .contains(kind);
        var fmt =
                c.has("format")
                        ? c.path("format")
                        : metrics.getOrDefault(content.path("measure").asText(), c.path("format"));
        var effect=conditions.apply(c,placed.value());
        var marks=effect.marks();
        String text = Objects.toString(raw, ""), style = effect.style(), pattern = "";
        String roundedMetric = null;
        if (numeric) {
            BigDecimal number = new BigDecimal(raw);
            // Normalized decimals can arrive as 1E+2. Keep the numeric value intact
            // and render ordinary business magnitudes consistently across outputs.
            if ((raw.contains("E") || raw.contains("e")) && Math.abs((long) number.scale()) <= 256) {
                text = number.toPlainString();
            }
            if (fmt.has("scale") || "percent".equals(fmt.path("kind").asText())) {
                int decimals = fmt.path("scale").asInt(2);
                boolean percent = "percent".equals(fmt.path("kind").asText());
                pattern =
                        (fmt.path("grouping").asBoolean() ? "#,##0" : "0")
                                + (decimals == 0 ? "" : "." + "0".repeat(decimals))
                                + (percent ? "%" : "");
                var format = new DecimalFormat(pattern, DecimalFormatSymbols.getInstance(locale));
                format.setRoundingMode(rounding);
                text = format.format(number);
                if (!"number".equals(kind))
                    roundedMetric =
                            number.setScale(decimals + (percent ? 2 : 0), rounding).toPlainString();
            }
        } else if (raw != null && "axisMember".equals(kind)) {
            LocalDate date = LocalDate.parse(raw);
            text =
                    switch (content.path("level").asText()) {
                        case "year" -> String.valueOf(date.getYear());
                        case "quarter" ->
                                date.getYear() + " Q" + (1 + (date.getMonthValue() - 1) / 3);
                        default -> date.toString().substring(0, 7);
                    };
        }
        var s = effect.properties();
        boolean heading = style.isBlank() && header;
        boolean subtotal = style.isBlank() && total && !"subreport".equals(kind);
        boolean bold = s.path("bold").asBoolean(heading || subtotal);
        String align = s.path("align").asText(heading ? "center" : numeric ? "right" : "left");
        double size = s.path("fontPt").asDouble(9) * scale;
        double available = (width - 1.8 - (marks!=null && marks.icon()!=null?4:0)) * PT;
        require(available > 0 && size >= 4, "TRACK_TOO_NARROW");
        boolean atomic = numeric || "axisMember".equals(kind);
        var font = FONTS.get(bold).deriveFont((float) size);
        require(font.canDisplayUpTo(text.replace("\n", "")) < 0, "MISSING_GLYPH");
        remaining -= text.length();
        require(remaining >= 0, "TEXT_LIMIT");
        if (atomic) {
            double measured = font.getStringBounds(text, CONTEXT).getWidth();
            if (measured > available) {
                size *= available / measured;
                require(size >= 6, "NUMBER_OVERFLOW");
            }
        } else text = wrap(text, font, available);
        int lines = 1 + (int) text.chars().filter(ch -> ch == '\n').count();
        double height = 2 + (marks!=null&&marks.bar()!=null?1.5:0) + lines * Math.max(4.5, size * 1.3 / PT);
        return new Ink(
                text,
                style,
                size,
                bold,
                align,
                s.path("color").asText(heading ? "#ffffff" : subtotal ? "#123F62" : "#172033"),
                s.path("fill").asText(heading ? "#244466" : subtotal ? "#E2EFF8" : "#FFFFFF"),
                numeric,
                pattern,
                roundedMetric,
                height,marks);
    }

    private String wrap(String raw, Font font, double width) {
        StringBuilder result = new StringBuilder();
        double used = 0;
        for (int i = 0; i < raw.length(); ) {
            int cp = raw.codePointAt(i);
            i += Character.charCount(cp);
            if (cp == '\n') {
                result.append('\n');
                used = 0;
                continue;
            }
            double dx = font.getStringBounds(Character.toString(cp), CONTEXT).getWidth();
            require(dx <= width, "TRACK_TOO_NARROW");
            if (used + dx > width) {
                result.append('\n');
                used = 0;
            }
            result.appendCodePoint(cp);
            used += dx;
        }
        return result.toString();
    }
}

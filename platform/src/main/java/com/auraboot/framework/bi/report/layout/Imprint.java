package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.require;

import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.io.*;
import java.util.*;

import javax.imageio.ImageIO;

/** The contract stores tenths of a millimetre. The sealed plan contains sheet coordinates in mm. */
public record Imprint(String png, boolean printImage, List<Field> fields) {
    @Schema(name = "ImprintField")
    public record Field(
            String cell, double x, double y, double width, double height, PrintMetrics.Ink ink) {}

    static Imprint resolve(
            JsonNode doc, double width, double height, List<PaperLayout.Page> pages) {
        return resolve(doc, width, height, pages, List.of());
    }

    static Imprint resolve(
            JsonNode doc,
            double width,
            double height,
            List<PaperLayout.Page> pages,
            List<Cell> instances) {
        var form = doc.at("/layout/imprint");
        if (form.isMissingNode()) return null;
        String png = form.path("png").asText(null);
        if (png != null) checkImage(png);
        require(form.path("fields").size() > 0, "IMPRINT_EMPTY");
        require(pages.size() == 1, "IMPRINT_SINGLE_PAGE");
        var fields = new ArrayList<Field>();
        var ids = new HashSet<String>();
        var templates = new HashMap<String, JsonNode>();
        for (var t : doc.at("/layout/cells")) templates.put(t.path("id").asText(), t);
        var metrics = new PrintMetrics(doc, instances);
        for (var n : form.path("fields")) {
            String id = n.path("cell").asText();
            require(ids.add(id) && templates.containsKey(id), "IMPRINT_CELL");
            double x = (form.path("dx").asInt() + n.path("x").asInt()) / 10d,
                    y = (form.path("dy").asInt() + n.path("y").asInt()) / 10d,
                    w = n.path("width").asInt() / 10d,
                    h = n.path("height").asInt() / 10d;
            require(
                    x >= 0 && y >= 0 && x + w <= width + 1e-7 && y + h <= height + 1e-7,
                    "IMPRINT_BOUNDS");
            for (var f : fields)
                require(
                        f.x + f.width <= x + 1e-7
                                || x + w <= f.x + 1e-7
                                || f.y + f.height <= y + 1e-7
                                || y + h <= f.y + 1e-7,
                        "IMPRINT_OVERLAP");
            var matches =
                    pages.getFirst().lines().stream()
                            .flatMap(l -> l.boxes().stream())
                            .filter(b -> id.equals(b.id()))
                            .toList();
            require(matches.size() == 1 && matches.getFirst().child() == null, "IMPRINT_INSTANCE");
            var box = matches.getFirst();
            var value =
                    instances.stream()
                            .filter(
                                    v ->
                                            v.id().equals(id)
                                                    && v.row().equals(box.row())
                                                    && v.column().equals(box.column()))
                            .findFirst()
                            .orElseGet(() -> new Cell(id, box.row(), box.column(), box.raw()));
            var ink =
                    metrics.ink(
                            new GridTracks.Positioned(templates.get(id), value, 0, 1, 1),
                            w,
                            1,
                            false,
                            false);
            require(ink.height() <= h, "IMPRINT_HEIGHT");
            fields.add(new Field(id, x, y, w, h, ink));
        }
        boolean proof = form.path("printImage").asBoolean();
        return new Imprint(proof ? png : null, proof, fields);
    }

    private static void checkImage(String png) {
        try {
            var data = Base64.getDecoder().decode(png);
            require(
                    data.length <= 393216
                            && data.length >= 24
                            && java.nio.ByteBuffer.wrap(data).getLong() == 0x89504E470D0A1A0AL,
                    "IMPRINT_PNG");
            try (var input =
                    new javax.imageio.stream.MemoryCacheImageInputStream(
                            new ByteArrayInputStream(data))) {
                var reader = ImageIO.getImageReadersByFormatName("png").next();
                try {
                    reader.setInput(input, true, true);
                    int w = reader.getWidth(0), h = reader.getHeight(0);
                    require(w > 0 && h > 0 && (long) w * h <= 8000000, "IMPRINT_PIXELS");
                    reader.read(0);
                } finally {
                    reader.dispose();
                }
            }
        } catch (IOException | IllegalArgumentException e) {
            require(false, "IMPRINT_PNG");
        }
    }
}

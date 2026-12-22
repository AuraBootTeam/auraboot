package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.*;

/** Each sheet has disjoint row and column ids. Only value dependencies may cross a boundary. */
public final class WorkbookGrid {
    private WorkbookGrid() {}

    public static List<JsonNode> ordered(JsonNode doc) {
        var sheets = new ArrayList<JsonNode>();
        sheets.add(doc);
        doc.at("/layout/tabs").forEach(sheets::add);
        sheets.sort(Comparator.comparingInt(s -> s.at("/layout/sheet/position").asInt()));
        return sheets;
    }

    public static JsonNode flatten(JsonNode doc) {
        var layout = doc.path("layout");
        if (!layout.has("sheet") && !layout.has("tabs")) return doc;
        var sheets = ordered(doc);
        var names = new HashSet<String>();
        var owners = new HashMap<String, Integer>();
        ObjectNode out = doc.deepCopy();
        ObjectNode grid = (ObjectNode) out.get("layout");
        grid.remove(List.of("tabs", "sheet", "regions", "analytics", "imprint"));
        for (String k : List.of("rows", "columns", "cells", "merges")) grid.putArray(k);
        int index = 0;
        for (var sheet : sheets) {
            var local = sheet.path("layout");
            var tag = local.path("sheet");
            String name = tag.path("name").asText();
            require(
                    tag.path("position").asInt(-1) == index && (sheet == doc || !local.has("tabs")),
                    "SHEET_ORDER",
                    "/layout/tabs");
            require(
                    !name.isBlank()
                            && name.equals(name.strip())
                            && name.length() <= 31
                            && !name.startsWith("'")
                            && !name.endsWith("'")
                            && name.chars().noneMatch(c -> c < 32 || "[]:*?/\\".indexOf(c) >= 0)
                            && names.add(name.toUpperCase(Locale.ROOT)),
                    "SHEET_NAME",
                    "/layout/sheet");
            String binding = str(local, "dataset");
            var descriptor = grid.withArray("sheetPlans").addObject();
            descriptor.put("name", name).put("dataset", binding);
            for (String group : List.of("cells", "rows", "columns", "merges", "regions")) {
                var list = descriptor.putArray(group);
                for (var item : local.path(group))
                    if (group.equals("cells")) list.add(str(item, "id"));
                    else list.add(item);
            }
            for (String group : List.of("relations", "axes", "bands")) {
                var list = descriptor.putArray(group);
                for (var item : local.path("analytics").path(group)) list.add(str(item, "id"));
            }
            for (var cell : local.path("cells"))
                grid.withObject("/cellSources").put(str(cell, "id"), binding);
            var rowIds = new HashSet<String>();
            var colIds = new HashSet<String>();
            for (var r : local.path("rows")) rowIds.add(str(r, "id"));
            for (var c : local.path("columns")) colIds.add(str(c, "id"));
            for (var c : local.path("cells")) {
                require(
                        rowIds.contains(str(c, "row"))
                                && colIds.contains(str(c, "column"))
                                && owners.put(str(c, "id"), index) == null,
                        "SHEET_CELL",
                        "/layout/cells");
            }
            for (String k : List.of("rows", "columns", "cells", "merges", "regions"))
                for (var v : local.path(k)) grid.withArray(k).add(v);
            if (local.has("analytics"))
                local.path("analytics")
                        .fields()
                        .forEachRemaining(
                                e -> {
                                    var a = grid.withObject("/analytics");
                                    if (e.getValue().isArray())
                                        e.getValue().forEach(v -> a.withArray(e.getKey()).add(v));
                                    else if (!a.has(e.getKey())) a.set(e.getKey(), e.getValue());
                                });
            index++;
        }
        for (var s : sheets) {
            var g = s.path("layout");
            int sheet = g.at("/sheet/position").asInt();
            for (var c : g.path("cells")) {
                for (String side : List.of("top", "left"))
                    if (c.at("/scope/" + side).has("cell"))
                        require(
                                owners.getOrDefault(c.at("/scope/" + side + "/cell").asText(), -1)
                                        == sheet,
                                "SHEET_PARENT",
                                "/layout/cells");
                visit(
                        c,
                        v -> {
                            if ("range".equals(v.path("kind").asText()))
                                require(
                                        Objects.equals(
                                                owners.get(v.at("/start/cell").asText()),
                                                owners.get(v.at("/end/cell").asText())),
                                        "SHEET_RANGE",
                                        "/layout/cells");
                        });
            }
            for (var m : g.path("merges"))
                require(
                        owners.getOrDefault(str(m, "anchor"), -1) == sheet,
                        "SHEET_MERGE",
                        "/layout/merges");
        }
        grid.put("repeatHeaderRows", 0);
        // The active tab is an editor preference, never a runtime join key.
        var driver =
                sheets.stream()
                        .map(t -> t.path("layout"))
                        .filter(t -> t.has("analytics") && !t.path("analytics").isEmpty())
                        .findFirst()
                        .orElse(sheets.getFirst().path("layout"));
        grid.put("dataset", str(driver, "dataset"));
        return out;
    }
}

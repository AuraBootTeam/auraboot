package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;

/** Bind behavior only to end-user inputs and components in this report. */
final class PanelContract {
    private static BigDecimal decimal(String value, String path) {
        require(value.matches("-?[0-9]{1,38}([.][0-9]{1,18})?"), "PANEL_NUMBER", path);
        return new BigDecimal(value);
    }

    static void validate(
            JsonNode panel,
            Map<String, JsonNode> parameters,
            JsonNode layout,
            JsonNode charts,
            Map<String, Map<String, JsonNode>> datasets) {

        var user = new HashMap<String, String>();
        parameters.forEach(
                (id, p) -> {
                    if ("user".equals(str(p, "input"))) user.put(id, str(p, "kind"));
                });
        var ids = new HashSet<String>();
        for (var c : layout.path(layout.has("cells") ? "cells" : "blocks")) ids.add(str(c, "id"));
        var visualIds = new HashSet<String>();
        int chartIndex = 0;
        for (var spec : charts) {
            String ptr = "/charts/" + chartIndex++, id = str(spec, "id");
            require(ids.add(id) && !user.containsKey(id), "CHART_ID", ptr);
            visualIds.add(id);
            var columns = datasets.get(str(spec, "dataset"));
            require(columns != null, "CHART_DATASET", ptr);
            require(!str(spec, "title").isBlank(), "CHART_TITLE", ptr);
            var axes = spec.path("channels");
            var expected =
                    switch (str(spec, "mark")) {
                        case "scatter" -> Set.of("x");
                        case "bubble" -> Set.of("x", "size");
                        case "track" -> Set.of("x", "y", "order");
                        case "flow" -> Set.of("x", "y", "toX", "toY");
                        case "region" ->
                                spec.path("regions").isEmpty()
                                        ? Set.of("x", "y")
                                        : Set.<String>of();
                        default -> Set.<String>of();
                    };
            require(axes.size() == expected.size(), "CHART_CHANNELS", ptr);
            for (String name : expected) {
                var column = columns.get(axes.path(name).asText());
                require(
                        column != null
                                && Set.of("decimal", "integer").contains(str(column, "type")),
                        "CHART_CHANNEL",
                        ptr + "/channels/" + name);
            }
            int points = 0;
            var mapLevels = new HashSet<String>();
            spec.path("levels").forEach(v -> mapLevels.add(v.asText()));
            var orderedLevels = new ArrayList<String>();
            spec.path("levels").forEach(v -> orderedLevels.add(v.asText()));
            var codes = new HashMap<String, Set<String>>();
            for (var polygon : spec.path("regions")) {
                var level = polygon.path("level").asText(orderedLevels.getFirst());
                codes.computeIfAbsent(level, ignored -> new HashSet<>()).add(str(polygon, "key"));
            }
            var parents = new HashMap<List<String>, String>();
            var regionLabels = new HashMap<List<String>, String>();
            for (var polygon : spec.path("regions")) {
                var level = polygon.path("level").asText(spec.path("levels").path(0).asText());
                var key = str(polygon, "key");
                require(mapLevels.contains(level), "CHART_REGION_LEVEL", ptr + "/regions");
                if (polygon.has("parent")) {
                    var parent = str(polygon, "parent");
                    int index = orderedLevels.indexOf(level);
                    require(
                            index > 0
                                    && !parent.isBlank()
                                    && codes.getOrDefault(orderedLevels.get(index - 1), Set.of())
                                            .contains(parent),
                            "CHART_REGION_PARENT",
                            ptr + "/regions");
                }
                String owner = polygon.path("parent").asText("");
                require(
                        owner.equals(
                                parents.computeIfAbsent(List.of(level, key), ignored -> owner)),
                        "CHART_REGION_PARENT",
                        ptr + "/regions");
                var label = polygon.path("label").asText(key);
                require(
                        !key.isBlank()
                                && !label.isBlank()
                                && label.equals(
                                        regionLabels.computeIfAbsent(
                                                List.of(level, key), ignored -> label)),
                        "CHART_REGION_KEY",
                        ptr + "/regions");
                require("region".equals(str(spec, "mark")), "CHART_MAP", ptr);
                for (var ring : polygon.path("rings")) {
                    require(ring.get(0).equals(ring.get(ring.size() - 1)), "CHART_RING", ptr);
                    for (var pair : ring)
                        require(
                                ++points <= 30000 && Math.abs(pair.path(1).asDouble()) <= 90,
                                "CHART_GEO",
                                ptr);
                }
            }
            for (var level : spec.path("levels"))
                require(columns.containsKey(level.asText()), "CHART_LEVEL", ptr);
            if (!"count".equals(str(spec, "aggregate"))) {
                var field = columns.get(spec.path("field").asText());
                require(
                        field != null && Set.of("decimal", "integer").contains(str(field, "type")),
                        "CHART_NUMBER",
                        ptr);
            } else require(!spec.has("field"), "CHART_COUNT", ptr);
        }
        if (panel.isMissingNode()) return;
        var deps = new HashMap<String, String>();
        for (var ctrl : panel.path("controls")) {
            String param = str(ctrl, "parameter");
            boolean lookup = "lookup".equals(str(ctrl, "widget"));
            require(ctrl.has("lookup") == lookup, "LOOKUP_CONFIG", "/panel/controls");
            if (!lookup) continue;
            var spec = ctrl.path("lookup");
            var columns = datasets.get(str(spec, "dataset"));
            require(
                    "text".equals(user.get(param)) && columns != null,
                    "LOOKUP_DATASET",
                    "/panel/controls");
            for (String key : List.of("valueField", "labelField", "parentField", "filterField"))
                if (spec.has(key))
                    require(columns.containsKey(str(spec, key)), "LOOKUP_FIELD", "/panel/controls");
            require(
                    spec.has("dependsOn") == spec.has("filterField"),
                    "LOOKUP_PARENT",
                    "/panel/controls");
            if (spec.has("dependsOn")) {
                String parent = str(spec, "dependsOn");
                require(
                        "text".equals(user.get(parent)) || "select".equals(user.get(parent)),
                        "LOOKUP_PARENT",
                        "/panel/controls");
                deps.put(param, parent);
            }
        }
        for (String from : deps.keySet()) {
            var visited = new HashSet<String>();
            for (String key = from; key != null; key = deps.get(key))
                require(visited.add(key), "LOOKUP_CYCLE", "/panel/controls");
        }
        if(!deps.isEmpty())ParameterBindings.order(parameters,deps);
        var seen = new HashSet<String>();
        int i = 0;
        for (var c : panel.path("controls")) {
            String ptr = "/panel/controls/" + i++,
                    key = str(c, "parameter"),
                    widget = str(c, "widget");
            require(user.containsKey(key) && seen.add(key), "PANEL_CONTROL", ptr);
            String kind = user.get(key);
            require(c.path("span").asInt() <= panel.path("columns").asInt(), "PANEL_WIDTH", ptr);
            switch (widget) {
                case "slider" -> {
                    require(kind.equals("number"), "PANEL_TYPE", ptr);
                    var min = decimal(c.path("minimum").asText("0"), ptr);
                    var max = decimal(c.path("maximum").asText("100"), ptr);
                    require(
                            min.compareTo(max) < 0
                                    && decimal(c.path("step").asText("1"), ptr).signum() > 0,
                            "PANEL_RANGE",
                            ptr);
                }
                case "organization", "department", "member" ->
                        require(kind.equals("text"), "PANEL_TYPE", ptr);
                case "monthRange" -> require(kind.equals("dateRange"), "PANEL_TYPE", ptr);
                case "chips", "search", "toggle" -> {
                    require(kind.equals("text") || kind.equals("select"), "PANEL_TYPE", ptr);
                    var options =
                            kind.equals("select")
                                    ? parameters.get(key).path("options")
                                    : c.path("choices");
                    var distinct = new HashSet<String>();
                    for (var o : options)
                        require(
                                !str(o, "value").isBlank() && distinct.add(str(o, "value")),
                                "PANEL_CHOICE",
                                ptr);
                    require(widget.equals("search") || !distinct.isEmpty(), "PANEL_CHOICE", ptr);
                    require(!widget.equals("toggle") || distinct.size() == 2, "PANEL_CHOICE", ptr);
                }
                default -> {}
            }
        }
        var dash = panel.path("dashboard");
        if (panel.has("dashboard"))
            require(
                    user.containsKey(str(dash, "parameter"))
                            && !user.get(str(dash, "parameter")).equals("dateRange")
                            && !str(dash, "group").isBlank(),
                    "PANEL_DASHBOARD",
                    "/panel/dashboard");
        i = 0;
        for (var rule : panel.path("rules")) {
            String ptr = "/panel/rules/" + i++, src = rule.path("source").asText();
            switch (str(rule, "event")) {
                case "change" -> require(user.containsKey(src), "PANEL_SOURCE", ptr);
                case "brush", "drill" -> require(visualIds.contains(src), "PANEL_SOURCE", ptr);
                case "pick" -> require(ids.contains(src), "PANEL_SOURCE", ptr);
                case "dashboard" -> require(panel.has("dashboard"), "PANEL_SOURCE", ptr);
                case "click" ->
                        require(!rule.path("label").asText("").isBlank(), "PANEL_LABEL", ptr);
                default -> {}
            }
            int index = 0;
            for (var action : rule.path("actions")) {
                String target = ptr + "/actions/" + index++;
                String kind = str(action, "kind");
                require(
                        kind.equals("refresh")
                                || user.containsKey(action.path("parameter").asText()),
                        "PANEL_TARGET",
                        target + "/parameter");
                require(kind.equals("set") == action.has("value"), "PANEL_ASSIGNMENT", target + "/kind");
            }
            index = 0;
            for (var condition : rule.path("conditions")) {
                String path = ptr + "/conditions/" + index++;
                validateValue(condition.path("left"), path + "/left", user.keySet());
                validateValue(condition.path("right"), path + "/right", user.keySet());
            }
            index = 0;
            for (var action : rule.path("actions")) {
                validateValue(action.path("value"), ptr + "/actions/" + index++ + "/value", user.keySet());
            }
        }
    }

    private static void validateValue(JsonNode value, String path, Set<String> parameters) {
        if (str(value, "fromKind").equals("parameter"))
            require(parameters.contains(value.path("parameter").asText()), "PANEL_PARAMETER", path + "/parameter");
        if (Set.of("add", "multiply").contains(str(value, "transform")))
            decimal(value.path("operand").asText(""), path + "/operand");
    }

    static void stage(JsonNode stage, JsonNode charts) {
        Set<String> remaining = new HashSet<>();
        for (var c : charts) remaining.add(str(c, "id"));
        var used = new HashSet<Integer>();
        for (var item : stage.path("items")) {
            require(remaining.remove(str(item, "id")), "STAGE_CHART", "/stage/items");
            int page = item.path("page").asInt(),
                    x = item.path("x").asInt(),
                    y = item.path("y").asInt(),
                    right = x + item.path("w").asInt(),
                    bottom = y + item.path("h").asInt();
            require(right <= 24 && bottom <= 16, "STAGE_BOUNDS", "/stage/items");
            for (int i = x; i < right; i++)
                for (int j = y; j < bottom; j++)
                    require(used.add(page * 384 + j * 24 + i), "STAGE_OVERLAP", "/stage/items");
        }
        require(remaining.isEmpty(), "STAGE_INCOMPLETE", "/stage/items");
    }
}

package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;
import static com.auraboot.framework.bi.report.compiler.ReportContract.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

final class GridBindings {
    private final JsonNode grid;
    private final JsonNode sources;
    private final Map<String, Map<String, JsonNode>> fields;
    private final Map<String, JsonNode> params, metrics, cells, relations, axes;
    private final List<String> rows, columns;
    private final List<JsonNode> bands;
    private final String master;
    private final Set<String> occupied = new HashSet<>();

    GridBindings(
            JsonNode sources,
            JsonNode grid,
            Map<String, Map<String, JsonNode>> fields,
            Map<String, JsonNode> params,
            Map<String, JsonNode> metrics) {
        this.grid = grid;
        this.sources = sources;
        this.fields = fields;
        this.params = params;
        this.metrics = metrics;
        master = str(grid, "dataset");
        require(fields.containsKey(master), "GRID_DATASET", "/layout/dataset");
        rows = List.copyOf(index(grid.path("rows"), "/layout/rows").keySet());
        columns = List.copyOf(index(grid.path("columns"), "/layout/columns").keySet());
        cells = index(grid.path("cells"), "/layout/cells");
        if (grid.has("analysis")) validateAnalysis(grid.path("analysis"));
        relations = index(grid.at("/analytics/relations"), "/layout/analytics/relations");
        axes = index(grid.at("/analytics/axes"), "/layout/analytics/axes");
        bands =
                new ArrayList<>(
                        index(grid.at("/analytics/bands"), "/layout/analytics/bands").values());
    }

    private void validateAnalysis(JsonNode spec) {
        String path = "/layout/analysis";
        var keys = new LinkedHashSet<String>();
        for (var level : spec.path("levels")) {
            field(master, level.asText(), path + "/levels");
            require(keys.add(level.asText()), "ANALYSIS_LEVEL", path);
        }
        for (var detail : spec.path("details")) field(master, detail.asText(), path + "/details");
        if (spec.has("amount"))
            require(
                    Set.of("decimal", "integer")
                            .contains(
                                    str(
                                            field(master, str(spec, "amount"), path + "/amount"),
                                            "type")),
                    "ANALYSIS_NUMBER",
                    path);
        if (spec.has("trigger")) {
            var cell = cells.get(str(spec, "trigger"));
            require(
                    cell != null
                            && cell.at("/content/kind").asText().equals("dimension")
                            && !cell.path("content").has("relation")
                            && cell.at("/content/field").equals(spec.at("/levels/0")),
                    "ANALYSIS_TRIGGER",
                    path);
        }
        Set<String> params = new HashSet<>();
        for (var pair : spec.at("/jump/mapping"))
            require(
                    keys.contains(str(pair, "field")) && params.add(str(pair, "parameter")),
                    "ANALYSIS_MAPPING",
                    path);
    }

    private JsonNode field(String ds, String id, String ptr) {
        var f = fields.getOrDefault(ds, Map.of()).get(id);
        require(f != null, "FIELD", ptr);
        return f;
    }

    private int first(JsonNode b) {
        return rows.indexOf(str(b, "firstRow"));
    }

    private int last(JsonNode b) {
        return rows.indexOf(str(b, "lastRow"));
    }

    private int row(JsonNode c) {
        return rows.indexOf(str(c, "row"));
    }

    private int col(JsonNode c) {
        return columns.indexOf(str(c, "column"));
    }

    private String anchorField(JsonNode b) {
        return cells.get(str(b, "anchor")).at("/content/field").asText();
    }

    private List<JsonNode> scope(int r) {
        return bands.stream().filter(b -> first(b) <= r && last(b) >= r).toList();
    }

    private Set<String> workbook;

    void validate() {
        validate(cells.keySet());
    }

    void validate(Set<String> all) {
        workbook = all;
        if (grid.has("printArea")) {
            var a = grid.path("printArea");
            int y = rows.indexOf(str(a, "firstRow")), x = columns.indexOf(str(a, "firstColumn"));
            require(
                    y >= 0
                            && x >= 0
                            && rows.indexOf(str(a, "lastRow")) >= y
                            && columns.indexOf(str(a, "lastColumn")) >= x,
                    "PRINT_AREA",
                    "/layout/printArea");
        }
        int i = 0;
        for (var r : relations.values()) {
            String ptr = "/layout/analytics/relations/" + i++;
            String ds = str(r, "dataset");
            require(!master.equals(ds) && fields.containsKey(ds), "RELATION_SOURCE", ptr);
            Set<String> left = new HashSet<>(), right = new HashSet<>();
            for (var k : r.path("keys")) {
                var a = field(master, str(k, "master"), ptr);
                var b = field(ds, str(k, "detail"), ptr);
                require(
                        a.path("type").equals(b.path("type"))
                                && !a.path("nullable").asBoolean()
                                && !b.path("nullable").asBoolean(),
                        "JOIN_TYPE",
                        ptr);
                require(
                        left.add(str(k, "master")) && right.add(str(k, "detail")),
                        "JOIN_DUPLICATE",
                        ptr);
            }
            if ("oneToOne".equals(str(r, "cardinality"))) {
                for (var source : sources)
                    if (ds.equals(str(source, "id")))
                        require(
                                right.containsAll(strings(source.path("grain"))),
                                "CARDINALITY",
                                ptr);
            }
        }
        validateBands();
        new GridRegions(grid);
        Set<String> placed = new HashSet<>();
        for (var f : grid.at("/imprint/fields"))
            require(
                    cells.containsKey(str(f, "cell")) && placed.add(str(f, "cell")),
                    "IMPRINT_CELL",
                    "/layout/imprint/fields");
        i = 0;
        for (var a : axes.values()) {
            String ptr = "/layout/analytics/axes/" + i++;
            var period = params.get(str(a, "period"));
            require(
                    "date".equals(str(field(master, str(a, "field"), ptr), "type"))
                            && period != null
                            && "dateRange".equals(str(period, "kind")),
                    "AXIS_BINDING",
                    ptr);
            var levels = strings(a.path("levels"));
            var heads =
                    cells.values().stream()
                            .filter(
                                    c ->
                                            "axisMember".equals(c.at("/content/kind").asText())
                                                    && c.at("/content/axis").equals(a.path("id")))
                            .sorted(Comparator.comparingInt(this::row))
                            .toList();
            require("month".equals(levels.getLast()), "LEVEL_ORDER", ptr);
            require(heads.size() == levels.size(), "AXIS_CHAIN", ptr);
            int prev = -1;
            for (int j = 0; j < levels.size(); j++) {
                int rank = List.of("year", "quarter", "month").indexOf(levels.get(j));
                require(rank > prev, "LEVEL_ORDER", ptr);
                prev = rank;
                require(
                        heads.get(j).at("/content/level").asText().equals(levels.get(j))
                                && (j == 0
                                        || heads.get(j)
                                                .at("/scope/top/cell")
                                                .equals(heads.get(j - 1).path("id"))),
                        "AXIS_CHAIN",
                        ptr);
            }
        }
        i = 0;
        for (var c : cells.values()) validateCell(c, "/layout/cells/" + i++);
        validateMerges();
    }

    private void validateBands() {
        bands.sort(Comparator.comparingInt(this::first).thenComparingInt(b -> -last(b)));
        Deque<JsonNode> stack = new ArrayDeque<>();
        for (var b : bands) {
            String p = "/layout/analytics/bands";
            var anchor = cells.get(str(b, "anchor"));
            require(
                    first(b) >= 0
                            && first(b) <= last(b)
                            && anchor != null
                            && row(anchor) == first(b)
                            && "bandMember".equals(anchor.at("/content/kind").asText()),
                    "BAND_ANCHOR",
                    p);
            while (!stack.isEmpty() && last(stack.peek()) < first(b)) stack.pop();
            var parent = stack.peek();
            require(
                    parent == null
                            ? !b.has("parentBand")
                            : parent.path("id").equals(b.path("parentBand"))
                                    && first(parent) < first(b)
                                    && last(parent) > last(b),
                    "BAND_PARENT",
                    p);
            String ds = master;
            if (b.has("relation")) {
                var rel = relations.get(str(b, "relation"));
                require(parent != null && rel != null, "BAND_RELATION", p);
                var keys = stack.stream().map(this::anchorField).toList();
                require(rel.path("keys").size() == keys.size(), "BAND_JOIN", p);
                for (var k : rel.path("keys"))
                    require(keys.contains(str(k, "master")), "BAND_JOIN", p);
                ds = str(rel, "dataset");
            }
            require(!field(ds, anchorField(b), p).path("nullable").asBoolean(), "NULL_KEY", p);
            stack.push(b);
        }
    }

    private void validateCell(JsonNode c, String p) {
        int ruleIndex = 0;
        for (var rule : c.path("rules")) {
            String path = p + "/rules/" + ruleIndex++;
            require(
                    rule.has("style") || rule.has("hide") || rule.has("visual"),
                    "RULE_EFFECT",
                    path);
            require(
                    rule.has("minimum") == rule.has("maximum")
                            && (!rule.has("minimum")
                                    || new java.math.BigDecimal(str(rule, "minimum"))
                                                    .compareTo(
                                                            new java.math.BigDecimal(
                                                                    str(rule, "maximum")))
                                            < 0),
                    "RULE_DOMAIN",
                    path);
            if (rule.has("expr")) {
                visit(
                        rule.path("expr"),
                        ref -> {
                            if (ref.has("cell"))
                                require(
                                        workbook.contains(str(ref, "cell")),
                                        "RULE_REFERENCE",
                                        path);
                        });
                com.auraboot.framework.bi.report.dataset.ReportFormula.validateCondition(
                        rule.path("expr"));
            }
        }
        var n = c.path("content");
        int y = row(c), x = col(c);
        require(x >= 0 && y >= 0 && occupied.add(y + "/" + x), "SLOT", p);
        var left = cells.get(c.at("/scope/left/cell").asText());
        var top = cells.get(c.at("/scope/top/cell").asText());
        if (c.at("/scope/left").has("cell"))
            require(
                    left != null
                            && row(left) == y
                            && col(left) < x
                            && "down".equals(left.at("/content/expand").asText()),
                    "LEFT_PARENT",
                    p + "/scope/left");
        if (c.at("/scope/top").has("cell"))
            require(
                    top != null
                            && col(top) == x
                            && row(top) < y
                            && ("right".equals(top.at("/content/expand").asText())
                                    || "axisMember".equals(top.at("/content/kind").asText())),
                    "TOP_PARENT",
                    p + "/scope/top");
        var chain = scope(y);
        var keys = chain.stream().map(this::anchorField).toList();
        String ds = master;
        if (n.has("relation")) {
            var rel = relations.get(str(n, "relation"));
            require(rel != null && !chain.isEmpty(), "RELATION_SCOPE", p);
            ds = str(rel, "dataset");
            for (var k : rel.path("keys"))
                require(keys.contains(str(k, "master")), "RELATION_SCOPE", p);
            if ("detailField".equals(str(n, "kind"))) {
                require(chain.getLast().path("relation").equals(rel.path("id")), "DETAIL_SCOPE", p);
                field(ds, str(n, "field"), p);
            } else {
                require(
                        chain.stream().noneMatch(b -> b.has("relation"))
                                && rel.path("keys").size() == keys.size(),
                        "INCOMPLETE_JOIN",
                        p);
            }
            if (n.has("bindings")) {
                Set<String> names = new HashSet<>(), bound = new HashSet<>();
                for (var b : n.path("bindings")) {
                    require(
                            names.add(str(b, "parameter"))
                                    && (b.has("param")
                                            ? params.containsKey(str(b, "param"))
                                            : keys.contains(str(b, "field"))),
                            "SUBREPORT_BINDING",
                            p);
                    bound.add(str(b, "field"));
                }
                require(bound.containsAll(keys), "SUBREPORT_BINDING", p);
            }
        }
        if (n.has("measure")) {
            var m = metrics.get(str(n, "measure"));
            require(m != null && ds.equals(str(m, "dataset")), "MEASURE_SOURCE", p);
            if (top != null && top.path("content").has("level"))
                require("month".equals(top.at("/content/level").asText()), "MEASURE_LEVEL", p);
        }
        switch (str(n, "kind")) {
            case "formula" -> {
                if (n.path("expr").findValuesAsText("kind").stream()
                        .anyMatch(k -> k.equals("lookup") || k.equals("array"))) {
                    try {
                        com.auraboot.framework.bi.report.dataset.ReportFormula.validateCell(
                                n.path("expr"));
                    } catch (RuntimeException e) {
                        require(false, "LOOKUP_ARGUMENT", p + "/expr");
                    }
                }
            }
            case "dimension" -> field(master, str(n, "field"), p);
            case "bandMember" ->
                    require(
                            !chain.isEmpty() && chain.getLast().path("anchor").equals(c.path("id")),
                            "MEMBER",
                            p);
            case "window" -> {
                var input = cells.get(str(n, "input"));
                var axis = axes.get(str(n, "axis"));
                require(
                        axis != null
                                && input != null
                                && "measure".equals(input.at("/content/kind").asText())
                                && monthly(input, n)
                                && scope(row(input)).equals(chain)
                                && !keys.isEmpty(),
                        "WINDOW_INPUT",
                        p);
                boolean rank = "rank".equals(n.at("/operation/op").asText());
                var expected = new ArrayList<>(keys);
                if (rank) expected.set(expected.size() - 1, str(axis, "field"));
                var parts = strings(n.path("partitionBy"));
                require(
                        expected.size() == parts.size() && parts.containsAll(expected),
                        "WINDOW_GRAIN",
                        p);
                require(
                        str(n, "orderBy").equals(rank ? str(n, "input") : str(axis, "field")),
                        "WINDOW_ORDER",
                        p);
                require(
                        "current".equals(str(n, "at"))
                                ? monthly(c, n)
                                : "none".equals(c.at("/scope/top/mode").asText()),
                        "WINDOW_POSITION",
                        p);
            }
        }
    }

    private boolean monthly(JsonNode c, JsonNode n) {
        var h = cells.get(c.at("/scope/top/cell").asText());
        return h != null
                && h.at("/content/axis").equals(n.path("axis"))
                && "month".equals(h.at("/content/level").asText());
    }

    private void validateMerges() {
        Set<String> covered = new HashSet<>();
        for (var m : grid.path("merges")) {
            String p = "/layout/merges";
            var c = cells.get(str(m, "anchor"));
            require(c != null, "MERGE_ANCHOR", p);
            int y = row(c),
                    x = col(c),
                    h = m.path("rowSpan").asInt(),
                    w = m.path("columnSpan").asInt();
            require(
                    h * w > 1 && y + h <= rows.size() && x + w <= columns.size(),
                    "MERGE_BOUNDS",
                    p);
            for (var b : bands)
                require(
                        (y >= first(b) || y + h <= first(b))
                                && (y > last(b) || y + h - 1 <= last(b)),
                        "BAND_MERGE",
                        p);
            for (int j = y; j < y + h; j++)
                for (int k = x; k < x + w; k++) {
                    String slot = j + "/" + k;
                    require(
                            covered.add(slot) && ((y == j && x == k) || !occupied.contains(slot)),
                            "MERGE_COLLISION",
                            p);
                }
        }
    }
}

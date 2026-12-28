package com.auraboot.framework.bi.report.compiler;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;

import java.security.MessageDigest;
import java.util.*;
import java.util.function.Consumer;

public final class ReportCompiler {

    static final ObjectMapper JSON =
            new ObjectMapper().enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY);

    public enum Op {
        READ,
        GROUP,
        AXIS,
        BAND,
        MEASURE,
        CELL,
        WINDOW,
        CHILD,
        BLOCK,
        LAYOUT,
    }

    public record Step(String id, Op op, List<String> inputs, String pointer, JsonNode spec) {
        public JsonNode spec() {
            return spec.deepCopy();
        }
    }

    public record Plan(String version, String dsl, String mode, String digest, List<Step> steps) {}

    public record Task(String step, String kernel) {}

    public record Stage(int level, List<Task> tasks) {}

    public static List<Stage> schedule(Plan p) {
        Map<String, Integer> levels = new HashMap<>();
        List<Stage> stages = new ArrayList<>();
        for (var s : p.steps()) {
            int level = 0;
            for (String dep : s.inputs()) {
                if (!levels.containsKey(dep))
                    throw new Failure("ORDER", "schedule", s.pointer(), List.of(s.id(), dep));
                level = Math.max(level, levels.get(dep) + 1);
            }
            if (levels.put(s.id(), level) != null)
                throw new Failure("DUPLICATE_STEP", "schedule", s.pointer(), List.of(s.id()));
            if (level == stages.size()) stages.add(new Stage(level, new ArrayList<>()));
            String kernel =
                    switch (s.op()) {
                        case READ -> "dataset";
                        case GROUP -> "hashGroup";
                        case BAND -> "repeat";
                        case AXIS -> "calendar";
                        case MEASURE -> "metric";
                        case CELL -> "cell";
                        case WINDOW -> "partition";
                        case CHILD -> "childBatch";
                        case BLOCK -> "flow";
                        case LAYOUT -> "assemble";
                    };
            stages.get(level).tasks().add(new Task(s.id(), kernel));
        }
        return stages.stream().map(s -> new Stage(s.level(), List.copyOf(s.tasks()))).toList();
    }

    public record Diagnostic(String code, String phase, String pointer, List<String> path) {}

    public static final class Failure extends RuntimeException {

        public final Diagnostic error;

        Failure(String code, String phase, String pointer, List<String> path) {
            super(code);
            error = new Diagnostic(code, phase, pointer, path);
        }
    }

    static void require(boolean ok, String code, String path) {
        if (!ok) throw new Failure(code, "bind", path, List.of());
    }

    static String str(JsonNode n, String k) {
        return n.path(k).asText();
    }

    static JsonNode canonical(JsonNode n) {
        if (n.isArray()) {
            var a = JSON.createArrayNode();
            n.forEach(v -> a.add(canonical(v)));
            return a;
        }
        if (!n.isObject()) return n;
        var o = JSON.createObjectNode();
        var keys = new TreeSet<String>();
        n.fieldNames().forEachRemaining(keys::add);
        for (String k : keys) o.set(k, canonical(n.get(k)));
        return o;
    }

    static String hash(Object object) {
        try {
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(
                                            JSON.writeValueAsBytes(
                                                    canonical(JSON.valueToTree(object)))));
        } catch (java.security.NoSuchAlgorithmException
                | com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    private ReportCompiler() {}

    private final Map<String, Step> graph = new TreeMap<>();

    void add(Op op, String name, Collection<String> deps, String ptr, JsonNode spec) {
        String key = op.name().toLowerCase(Locale.ROOT) + "/" + name;
        require(
                graph.putIfAbsent(
                                key,
                                new Step(
                                        key,
                                        op,
                                        List.copyOf(new TreeSet<>(deps)),
                                        ptr,
                                        spec.deepCopy()))
                        == null,
                "DUPLICATE",
                ptr);
    }

    static void visit(JsonNode n, Consumer<JsonNode> fn) {
        fn.accept(n);
        if (n.isContainerNode()) n.forEach(child -> visit(child, fn));
    }

    public static Plan compile(JsonNode d) {
        ReportContract.validate(d);
        require(
                str(d, "version").equals("2.1.0")
                        && str(d, "$schema").equals("auraboot://schemas/report/v2.1"),
                "VERSION",
                "/version");
        return new ReportCompiler().build(d);
    }

    private Plan build(JsonNode source) {
        var d = WorkbookGrid.flatten(source);
        var l = d.path("layout");
        var a = l.path("analytics");
        var mode = str(l, "kind");
        var fields = new HashMap<String, Set<String>>();
        int i = 0;
        for (var ds : d.path("datasets")) {
            String name = str(ds, "id");
            Set<String> keys = new HashSet<>();
            ds.path("fields").forEach(f -> keys.add(str(f, "id")));
            if ("analysis".equals(ds.at("/source/kind").asText()))
                AnalysisBinding.validate(ds, "/datasets/" + i);
            fields.put(name, keys);
            add(Op.READ, name, List.of(), "/datasets/" + i++, ds);
        }
        i = 0;
        for (var m : d.path("measures")) {
            String ds = str(m, "dataset");
            var deps = new ArrayList<>(List.of("read/" + ds));
            var criteria = new HashSet<String>();
            for (var match : m.path("groupMatch")) {
                String key = str(match, "field");
                require(fields.getOrDefault(ds, Set.of()).contains(key) && criteria.add(key),
                        "GROUP_MATCH_FIELD", "/measures/" + i + "/groupMatch");
            }
            if (m.has("field"))
                require(
                        fields.getOrDefault(ds, Set.of()).contains(str(m, "field")),
                        "UNKNOWN_FIELD",
                        "/measures/" + i + "/field");
            visit(
                    m.path("expr"),
                    v -> {
                        if (v.has("measure")) deps.add("measure/" + str(v, "measure"));
                    });
            add(Op.MEASURE, str(m, "id"), deps, "/measures/" + i++, m);
        }
        String master = "read/" + str(l, "dataset");
        var reads = new HashMap<String, String>();
        var owner = new HashMap<String, String>();
        for (var sheet : l.path("sheetPlans"))
            for (String group : List.of("relations", "axes", "bands", "cells"))
                for (var id : sheet.path(group)) {
                    reads.put(group + "/" + id.asText(), "read/" + str(sheet, "dataset"));
                    owner.put(group + "/" + id.asText(), str(sheet, "name"));
                }
        i = 0;
        for (var r : a.path("relations"))
            add(
                    Op.GROUP,
                    str(r, "id"),
                    List.of(
                            reads.getOrDefault("relations/" + str(r, "id"), master),
                            "read/" + str(r, "dataset")),
                    "/layout/analytics/relations/" + i++,
                    r);
        i = 0;
        for (var axis : a.path("axes"))
            add(
                    Op.AXIS,
                    str(axis, "id"),
                    List.of(reads.getOrDefault("axes/" + str(axis, "id"), master)),
                    "/layout/analytics/axes/" + i++,
                    axis);
        var tracks = new ArrayList<String>();
        l.path("rows").forEach(r -> tracks.add(str(r, "id")));
        i = 0;
        for (var b : a.path("bands")) {
            var deps =
                    new ArrayList<>(List.of(reads.getOrDefault("bands/" + str(b, "id"), master)));
            if (b.has("parentBand")) deps.add("band/" + str(b, "parentBand"));
            if (b.has("relation")) deps.add("group/" + str(b, "relation"));
            add(Op.BAND, str(b, "id"), deps, "/layout/analytics/bands/" + i++, b);
        }
        var grid = new GridIndex(l, l.path("cells"));
        var rangeEdges = new int[] {0};
        var refs = new HashMap<String, String>();
        for (var c : l.path("cells")) {
            String id = str(c, "id");
            String prefix =
                    switch (str(c.path("content"), "kind")) {
                        case "window" -> "window/";
                        case "subreport" -> "child/";
                        default -> "cell/";
                    };
            require(refs.put(id, prefix + id) == null, "DUPLICATE_CELL", "/layout/cells");
        }
        i = 0;
        for (var c : l.path("cells")) {
            var n = c.path("content");
            String id = str(c, "id");
            int row = tracks.indexOf(str(c, "row"));
            var deps =
                    new ArrayList<>(
                            List.of(
                                    "read/"
                                            + l.path("cellSources")
                                                    .path(id)
                                                    .asText(str(l, "dataset"))));
            for (var axis : a.path("axes"))
                if (Objects.equals(owner.get("axes/" + str(axis, "id")), owner.get("cells/" + id)))
                    deps.add("axis/" + str(axis, "id"));
            for (var b : a.path("bands"))
                if (row >= tracks.indexOf(str(b, "firstRow"))
                        && row <= tracks.indexOf(str(b, "lastRow")))
                    deps.add("band/" + str(b, "id"));
            for (var side : List.of("left", "top")) {
                var parent = grid.parent(c, side);
                if (!parent.isEmpty()) deps.add(refs.getOrDefault(parent, "missing/" + parent));
            }
            String pointer = "/layout/cells/" + i + "/content/expr";
            if (n.has("measure")) deps.add("measure/" + str(n, "measure"));
            if (n.has("axis")) deps.add("axis/" + str(n, "axis"));
            if (n.has("relation")) deps.add("group/" + str(n, "relation"));
            if (n.has("input"))
                deps.add(refs.getOrDefault(str(n, "input"), "missing/" + str(n, "input")));
            visit(
                    n.path("expr"),
                    v -> {
                        if ("range".equals(v.path("kind").asText())) {
                            var members = grid.range(v, pointer);
                            rangeEdges[0] += members.size();
                            require(rangeEdges[0] <= 250000, "RANGE_LIMIT", pointer);
                            for (var member : members) deps.add(refs.get(member));
                        }
                        if (v.has("cell"))
                            deps.add(
                                    refs.getOrDefault(str(v, "cell"), "missing/" + str(v, "cell")));
                    });
            Op op = Op.valueOf(refs.get(id).split("/")[0].toUpperCase(Locale.ROOT));
            add(op, id, deps, "/layout/cells/" + i++, c);
        }
        i = 0;
        for (var b : l.path("blocks")) {
            var deps = new ArrayList<String>();
            if (b.has("dataset")) deps.add("read/" + str(b, "dataset"));
            for (String key : List.of("measures", "totals"))
                b.path(key).forEach(m -> deps.add("measure/" + m.asText()));
            b.path("series").forEach(s -> deps.add("measure/" + str(s, "measure")));
            add(Op.BLOCK, str(b, "id"), deps, "/layout/blocks/" + i++, b);
        }
        if (d.has("analysisBuckets") || d.path("analysisOrder").has("remainder")) {
            var ds = d.at("/datasets/0");
            require(
                    fields.size() == 1
                            && Set.of("shared", "model").contains(ds.at("/source/kind").asText())
                            && !l.has("sheetPlans")
                            && !l.has("analytics")
                            && !d.has("fill"),
                    "PARTITION_SOURCE",
                    "/analysisBuckets");
            Set<String> text = new HashSet<>();
            for (var f : ds.path("fields"))
                if ("string".equals(str(f, "type"))) text.add(str(f, "id"));
            for (var rule : d.path("analysisBuckets"))
                require(
                        text.contains(str(rule, "field"))
                                && (!rule.has("label") || !str(rule, "label").isBlank()),
                        "PARTITION_FIELD",
                        "/analysisBuckets");
            var ranked = d.path("analysisOrder");
            if (ranked.has("remainder")) {
                require(
                        ranked.path("top").asInt() > 0 && !str(ranked, "remainder").isBlank(),
                        "PARTITION_TOP",
                        "/analysisOrder");
                for (var axis : ranked.path("axes"))
                    require(text.contains(axis.asText()), "PARTITION_FIELD", "/analysisOrder/axes");
            }
        }
        if (d.has("analysisOrder")) {
            var order = d.path("analysisOrder");
            var axes = new ArrayList<String>();
            order.path("axes").forEach(field -> axes.add(field.asText()));
            var actual = new ArrayList<String>();
            if (mode.equals("block")) {
                var block = l.at("/blocks/0");
                require(l.path("blocks").size() == 1 && "groupedTable".equals(str(block, "kind")),
                        "ANALYSIS_LAYOUT", "/analysisOrder");
                for (var group : block.path("groups")) {
                    require(
                            !group.path("subtotal").asBoolean(),
                            "ANALYSIS_SUBTOTAL",
                            "/analysisOrder");
                    actual.add(str(group, "field"));
                }
            } else {
                for (var cell : l.path("cells")) {
                    var content = cell.path("content");
                    if ("dimension".equals(str(content, "kind"))) {
                        require(
                                "down".equals(str(content, "expand"))
                                        && "source".equals(content.path("order").asText("source")),
                                "ANALYSIS_AXIS",
                                "/analysisOrder");
                        actual.add(str(content, "field"));
                    }
                }
            }
            require(fields.size() == 1 && axes.equals(actual)
                            && graph.containsKey("measure/" + str(order, "measure")),
                    "ANALYSIS_BINDING", "/analysisOrder");
        }
        ObjectNode meta = d.deepCopy();
        meta.remove(List.of("datasets", "measures", "$schema", "version"));
        ((ObjectNode) meta.get("layout")).remove(List.of("analytics", "cells", "blocks"));
        if (mode.equals("block")) {
            var order = ((ObjectNode) meta.get("layout")).putArray("blockOrder");
            l.get("blocks").forEach(b -> order.add("block/" + str(b, "id")));
        }
        add(Op.LAYOUT, "root", List.copyOf(graph.keySet()), "/layout", meta);
        var ordered = new ArrayList<Step>();
        var done = new HashSet<String>();
        var path = new LinkedHashSet<String>();
        for (String id : graph.keySet()) sort(id, ordered, done, path);
        return new Plan("1.0", str(d, "version"), mode, hash(source), List.copyOf(ordered));
    }

    private void sort(String id, List<Step> out, Set<String> done, Set<String> path) {
        if (done.contains(id)) return;
        Step step = graph.get(id);
        if (step == null || path.contains(id)) {
            var trace = new ArrayList<>(path);
            trace.add(id);
            throw new Failure(
                    step == null ? "MISSING_REF" : "CYCLE",
                    "schedule",
                    graph.get(trace.get(trace.size() - 2)).pointer(),
                    trace);
        }
        require(path.size() < 256, "DEPENDENCY_DEPTH", step.pointer());
        path.add(id);
        for (String dep : step.inputs()) sort(dep, out, done, path);
        path.remove(id);
        done.add(id);
        out.add(step);
    }
}

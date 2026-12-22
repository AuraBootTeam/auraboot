package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.networknt.schema.JsonSchema;
import com.networknt.schema.JsonSchemaFactory;
import com.networknt.schema.SpecVersion;

import java.io.IOException;
import java.util.*;

final class ReportContract {
    private static final JsonSchema ROOT = schema("ReportDocument");
    private static final JsonSchema PACKAGE = schema("ReportTemplate");

    private static JsonSchema schema(String entry) {
        try (var in = ReportContract.class.getResourceAsStream("/report/v2.1/report.schema.json")) {
            ObjectNode root = (ObjectNode) JSON.readTree(Objects.requireNonNull(in));
            root.remove("$id");
            root.put("$ref", "#/$defs/" + entry);
            return JsonSchemaFactory.getInstance(SpecVersion.VersionFlag.V202012).getSchema(root);
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    private static void bounds(JsonNode n, int depth, int[] count) {
        require(depth <= 64 && ++count[0] <= 250000, "DOCUMENT_LIMIT", "");
        if (n.isContainerNode()) n.forEach(v -> bounds(v, depth + 1, count));
    }

    static JsonNode unpack(JsonNode n) {
        if (n.has("format")) {
            check(n, PACKAGE);
            return n.path("dsl");
        }
        return n;
    }

    private static void check(JsonNode n, JsonSchema schema) {
        bounds(n, 0, new int[1]);
        var errors = schema.validate(n);
        if (!errors.isEmpty()) {
            var location =
                    errors.stream()
                            .map(e -> e.getInstanceLocation().toString())
                            .max(
                                    Comparator.comparingInt(String::length)
                                            .thenComparing(Comparator.naturalOrder()))
                            .orElse("$");
            String pointer =
                    location.substring(1).replace(".", "/").replace("[", "/").replace("]", "");
            throw new Failure("SCHEMA", "schema", pointer, List.of());
        }
    }

    static Map<String, JsonNode> index(JsonNode nodes, String ptr) {
        Map<String, JsonNode> ids = new LinkedHashMap<>();
        for (var n : nodes) {
            int i = ids.size();
            require(ids.put(str(n, "id"), n) == null, "DUPLICATE_ID", ptr + "/" + i);
        }
        return ids;
    }

    static List<String> strings(JsonNode nodes) {
        List<String> items = new ArrayList<>();
        nodes.forEach(n -> items.add(n.asText()));
        return items;
    }

    static void validate(JsonNode d) {
        check(d, ROOT);
        var e = d.path("execution");
        for (String key : List.of("maxStored", "maxWindow"))
            require(
                    e.path(key).asLong() <= e.path("maxLogical").asLong(),
                    "LIMITS",
                    "/execution/" + key);
        var styles = index(d.path("styles"), "/styles");
        visit(
                d,
                v -> {
                    if (v.has("style"))
                        require(styles.containsKey(str(v, "style")), "UNKNOWN_STYLE", "/styles");
                });
        var params = index(d.path("parameters"), "/parameters");
        for (var p : ParameterBindings.order(d.path("parameters"))) ReportPeriods.validate(p);
        var metrics = index(d.path("measures"), "/measures");
        var sources = index(d.path("datasets"), "/datasets");
        var fields = new HashMap<String, Map<String, JsonNode>>();
        int i = 0;
        for (var ds : sources.values()) {
            String ptr = "/datasets/" + i++;
            for (var filter : ds.path("filters")) {
                var def = params.get(filter.at("/value/param").asText());
                require(
                        "in".equals(filter.path("operator").asText())
                                == (def != null && def.path("multiple").asBoolean()),
                        "FILTER_MULTIPLE",
                        ptr);
            }
            var f = index(ds.path("fields"), ptr + "/fields");
            fields.put(str(ds, "id"), f);
            require(f.keySet().containsAll(strings(ds.path("grain"))), "FIELD", ptr + "/grain");
            // BI fields belong to the upstream model. Only projected fields are in report scope.
            visit(
                    "analysis".equals(ds.at("/source/kind").asText())
                            ? ((com.fasterxml.jackson.databind.node.ObjectNode) ds.deepCopy()).without("source")
                            : ds,
                    v -> {
                        if (v.has("param"))
                            require(params.containsKey(str(v, "param")), "PARAMETER", ptr);
                        if (v.has("field")) require(f.containsKey(str(v, "field")), "FIELD", ptr);
                    });
        }
        i = 0;
        for (var m : metrics.values()) {
            String ptr = "/measures/" + i++;
            var f = fields.get(str(m, "dataset"));
            require(f != null, "DATASET", ptr);
            if (m.has("field")) {
                var value = f.get(str(m, "field"));
                require(value != null, "UNKNOWN_FIELD", ptr + "/field");
                require(
                        "count".equals(str(m, "op"))
                                || Set.of("integer", "decimal").contains(str(value, "type")),
                        "MEASURE_TYPE",
                        ptr);
            }
        }
        var layout = WorkbookGrid.flatten(d).path("layout");
        PanelContract.validate(d.path("panel"), params, layout, d.path("charts"), fields);
        if (d.has("stage")) PanelContract.stage(d.get("stage"), d.path("charts"));
        if (d.has("fill") && !layout.has("cells"))
            EntryContract.validate(d.path("fill"), sources, fields, java.util.Set.of());
        if (layout.has("cells")) {
            var all = index(layout.path("cells"), "/layout/cells").keySet();
            if (d.has("fill")) EntryContract.validate(d.path("fill"), sources, fields, all);
            if (!layout.findValues("chart").isEmpty())
                new ChartRanges(d).validate(layout.path("cells"));
            index(layout.path("rows"), "/layout/rows");
            index(layout.path("columns"), "/layout/columns");
            for (var tab : WorkbookGrid.ordered(d)) {
                try {
                    new GridBindings(d.path("datasets"), tab.path("layout"), fields, params, metrics)
                            .validate(all);
                } catch (Failure failure) {
                    var error = failure.error;
                    if (tab != d && error.pointer().startsWith("/layout/")) {
                        var tabs = d.at("/layout/tabs");
                        for (int t = 0; t < tabs.size(); t++)
                            if (tabs.get(t) == tab)
                                throw new Failure(error.code(), error.phase(),
                                        "/layout/tabs/" + t + error.pointer(), error.path());
                    }
                    throw failure;
                }
            }
        } else {
            i = 0;
            for (var b : layout.path("blocks")) {
                String ptr = "/layout/blocks/" + i++;
                var f = fields.get(str(b, "dataset"));
                if (b.has("dataset")) require(f != null, "DATASET", ptr);
                if (b.has("category")) require(f.containsKey(str(b, "category")), "FIELD", ptr);
                if ("crossTab".equals(str(b, "kind"))) {
                    require(
                            f.keySet().containsAll(strings(b.path("rows")))
                                    && f.keySet().containsAll(strings(b.path("columns"))),
                            "FIELD",
                            ptr);
                }
                var refs = strings(b.path("measures"));
                refs.addAll(strings(b.path("totals")));
                b.path("series").forEach(series -> refs.add(str(series, "measure")));
                for (String id : refs)
                    require(
                            metrics.containsKey(id)
                                    && metrics.get(id).path("dataset").equals(b.path("dataset")),
                            "MEASURE_SOURCE",
                            ptr);
                visit(
                        b,
                        v -> {
                            if (v.has("field") && f != null)
                                require(f.containsKey(str(v, "field")), "FIELD", ptr);
                            if (v.has("param"))
                                require(params.containsKey(str(v, "param")), "PARAMETER", ptr);
                        });
            }
        }
    }
}

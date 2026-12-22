package com.auraboot.framework.bi.report.compiler;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/** Project the bound DAG without serializing expressions, arguments or source records. */
public final class ResultLineage {
    private ResultLineage() {}

    public record LineageNode(
            String kind,
            String operation,
            String label,
            String target,
            String shared,
            Integer version,
            String field,
            List<Integer> inputs) {}

    public record LineageGraph(
            Integer revision, Integer publication, boolean detailed, List<LineageNode> nodes,
            com.auraboot.framework.bi.report.dataset.InstanceLineage.InstanceSnapshot instances) {
        public LineageGraph sealed(com.auraboot.framework.bi.report.dataset.InstanceLineage.InstanceSnapshot snapshot) {
            return new LineageGraph(revision, publication, detailed, nodes, detailed ? snapshot : null);
        }
    }

    public static LineageGraph draft(JsonNode input) {
        return build(ReportContract.unpack(input), true, null, null, null);
    }

    public static LineageGraph build(
            JsonNode doc,
            boolean detailed,
            Integer revision,
            Integer publication,
            Set<String> bound) {
        var plan = ReportCompiler.compile(doc);
        var graph = new Builder(detailed, bound);
        var locations = new HashMap<String, String>();
        int page = 0;
        for (var sheet : WorkbookGrid.ordered(doc)) {
            var grid = sheet.path("layout");
            var rows = positions(grid.path("rows"));
            var columns = positions(grid.path("columns"));
            String prefix = ++page + "!";
            for (var cell : grid.path("cells")) {
                int column = columns.getOrDefault(cell.path("column").asText(), 0);
                String name = "";
                for (; column > 0; column = (column - 1) / 26)
                    name = (char) ('A' + (column - 1) % 26) + name;
                locations.put(
                        cell.path("id").asText(),
                        prefix + name + rows.get(cell.path("row").asText()));
            }
        }
        for (var step : plan.steps()) graph.append(step, locations);
        var ranges = new ChartRanges(doc);
        for (var sheet : WorkbookGrid.ordered(doc))
            for (var cell : sheet.at("/layout/cells"))
                if (cell.has("chart")) {
                    String anchor = cell.path("id").asText();
                    var chart = cell.path("chart");
                    var inputs = new LinkedHashSet<Integer>();
                    inputs.add(graph.cells.get(anchor));
                    if (chart.has("titleCell"))
                        inputs.add(graph.cells.get(chart.path("titleCell").asText()));
                    String first = chart.path("category").asText();
                    for (var id : ranges.vector(first, chart.path("categoryEnd").asText(first)))
                        inputs.add(graph.cells.get(id));
                    for (var series : chart.path("series")) {
                        String from = series.path("source").asText();
                        for (var id : ranges.vector(from, series.path("end").asText(from)))
                            inputs.add(graph.cells.get(id));
                    }
                    graph.add(
                            "GRID_CHART",
                            "",
                            chart.path("title").asText(),
                            anchor,
                            locations.get(anchor),
                            inputs);
                }
        int chartIndex = 0;
        for (var chart : doc.path("charts")) {
            String read = "read/" + chart.path("dataset").asText();
            var inputs = new LinkedHashSet<Integer>();
            graph.field(inputs, read, chart.path("field"));
            chart.path("levels").forEach(f -> graph.field(inputs, read, f));
            chart.path("channels").forEach(f -> graph.field(inputs, read, f));
            ReportCompiler.require(graph.ids.containsKey(read), "CHART_DATASET", "/charts");
            if (inputs.isEmpty()) inputs.add(graph.ids.get(read));
            graph.add(
                    "CHART",
                    chart.path("aggregate").asText(),
                    chart.path("title").asText(),
                    chart.path("id").asText(),
                    Integer.toString(++chartIndex),
                    inputs);
        }
        return new LineageGraph(revision, publication, detailed, List.copyOf(graph.nodes), null);
    }

    private static Map<String, Integer> positions(JsonNode list) {
        var result = new HashMap<String, Integer>();
        list.forEach(item -> result.put(item.path("id").asText(), result.size() + 1));
        return result;
    }

    private static final class Builder {
        final boolean detailed;
        final List<LineageNode> nodes = new ArrayList<>();
        final Map<String, Integer> cells = new HashMap<>();
        final Map<String, Integer> ids = new HashMap<>();
        final Map<String, String> relations = new HashMap<>();

        final Set<String> bound;

        Builder(boolean detailed, Set<String> bound) {
            this.bound = bound;
            this.detailed = detailed;
        }

        int add(
                String kind,
                String operation,
                String label,
                String target,
                String location,
                Set<Integer> inputs) {
            nodes.add(
                    new LineageNode(
                            kind,
                            operation,
                            detailed && !label.isBlank() ? label : location,
                            detailed ? target : null,
                            null,
                            null,
                            null,
                            List.copyOf(inputs)));
            return nodes.size() - 1;
        }

        void field(Set<Integer> inputs, String read, JsonNode name) {
            if (name.isTextual() && ids.containsKey(read + "/" + name.asText()))
                inputs.add(ids.get(read + "/" + name.asText()));
        }

        void read(String read, JsonNode ds) {
            var source = ds.path("source");
            var query = source.path("query");
            String kind = source.path("kind").asText();
            String label = ds.path("id").asText();
            for (String key : List.of("modelCode", "queryCode", "queryRef", "code"))
                if (source.has(key)) label += " · " + source.path(key).asText();
            if (query.has("modelCode")) label += " · " + query.path("modelCode").asText();
            if (source.has("version")) label += " v" + source.path("version").asText();
            int index = add("READ", kind, label, null, null, Set.of());
            for (var filter : query.path("filters"))
                index =
                        add(
                                "FILTER",
                                filter.path("operator").asText(),
                                filter.path("field").asText(),
                                null,
                                null,
                                Set.of(index));
            if (query.has("timeRange"))
                index = add("FILTER", "timeRange", "", null, null, Set.of(index));
            for (var filter : ds.path("filters")) {
                var param = filter.at("/value/param");
                if (bound != null
                        && param.isTextual()
                        && !bound.contains(param.asText())
                        && "omit".equals(filter.path("missing").asText())) continue;
                String condition = filter.path("field").asText();
                if (param.isTextual()) condition += " · @" + param.asText();
                index =
                        add(
                                "FILTER",
                                filter.path("operator").asText(),
                                condition,
                                null,
                                null,
                                Set.of(index));
            }
            ids.put(read, index);
            // AnalysisBinding validates position, dimensions and then the ordered metrics.
            int offset = 1 + query.path("dimensions").size();
            int position = 0;
            for (var field : ds.path("fields")) {
                String id = field.path("id").asText();
                var metric = query.path("metrics").get(position++ - offset);
                boolean shared = detailed && "shared".equals(kind);
                ids.put(read + "/" + id, nodes.size());
                nodes.add(
                        new LineageNode(
                                "FIELD",
                                metric == null ? "" : metric.path("aggregation").asText(),
                                detailed
                                        ? field.path("label").asText(id)
                                                + (metric == null
                                                        ? ""
                                                        : " · " + metric.path("field").asText())
                                        : null,
                                null,
                                shared ? source.path("code").asText() : null,
                                shared ? source.path("version").asInt() : null,
                                detailed ? id : null,
                                List.of(index)));
            }
        }

        void append(ReportCompiler.Step step, Map<String, String> locations) {
            var spec = step.spec();
            String kind = step.op().name();
            if (kind.equals("LAYOUT")) return;
            if (kind.equals("READ")) {
                read(step.id(), spec);
                return;
            }
            String id = spec.path("id").asText();
            var value = spec.has("content") ? spec.path("content") : spec;
            String read =
                    step.inputs().stream()
                            .filter(s -> s.startsWith("read/"))
                            .findFirst()
                            .orElse("");
            if (kind.equals("GROUP")) relations.put(id, "read/" + spec.path("dataset").asText());
            String binding = relations.getOrDefault(value.path("relation").asText(), read);
            var inputs = new LinkedHashSet<Integer>();
            if (kind.equals("GROUP")) {
                String detail = relations.get(id);
                String master =
                        step.inputs().stream()
                                .filter(dep -> !dep.equals(detail))
                                .findFirst()
                                .orElse(detail);
                for (var key : spec.path("keys")) {
                    field(inputs, master, key.path("master"));
                    field(inputs, detail, key.path("detail"));
                }
            }
            field(inputs, binding, value.path("field"));
            field(inputs, read, spec.path("category"));
            field(inputs, read, value.path("orderBy"));
            value.path("partitionBy").forEach(f -> field(inputs, read, f));
            for (String group : List.of("columns", "groups", "rows", "bindings"))
                value.path(group)
                        .forEach(c -> field(inputs, read, c.isTextual() ? c : c.path("field")));
            boolean bound = !inputs.isEmpty();
            for (String dep : step.inputs())
                if (!(bound && dep.equals(read))) inputs.add(ids.get(dep));
            String location =
                    spec.has("content")
                            ? locations.get(id)
                            : kind.equals("BLOCK")
                                    ? Integer.toString(
                                            Integer.parseInt(
                                                            step.pointer()
                                                                    .substring(
                                                                            step.pointer()
                                                                                            .lastIndexOf(
                                                                                                    '/')
                                                                                    + 1))
                                                    + 1)
                                    : null;
            String label =
                    spec.path("label")
                            .asText(spec.path("title").asText(location == null ? id : location));
            if (value.has("metricCode"))
                label +=
                        " · "
                                + value.path("metricCode").asText()
                                + " v"
                                + value.path("version").asText();
            String op =
                    value.at("/operation/op")
                            .asText(
                                    value.path("op")
                                            .asText(
                                                    value.path("cardinality")
                                                            .asText(
                                                                    value.path("kind")
                                                                            .asText(""))));
            var expr = value.path("expr");
            if (expr.isObject())
                op +=
                        " · "
                                + expr.path("op")
                                        .asText(expr.path("fn").asText(expr.path("kind").asText()));
            if (spec.has("content")) cells.put(id, nodes.size());
            ids.put(step.id(), add(kind, op, label, id, location, inputs));
        }
    }
}

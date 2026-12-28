package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.math.BigDecimal;
import java.util.*;

/** Resolve a physical selection against the authorized seal. Never accept a viewer's SQL scope. */
final class TraceInstance {
    private static void check(boolean condition) {
        require(condition, 422, "TRACE_INSTANCE");
    }

    private static JsonNode byId(JsonNode nodes, String id) {
        check(id != null && !id.isBlank());
        for (var n : nodes) if (id.equals(n.path("id").asText())) return n;
        throw new Problem(422, "TRACE_INSTANCE");
    }

    static ObjectNode resolve(JsonNode doc, Seal seal, JsonNode ref) {
        String position = ref.path("position").asText();
        check(position.matches("[1-9][0-9]{0,5}/[0-9]{1,5}/[0-9]{1,5}(/[0-9]{1,5})?"));
        var point = Arrays.stream(position.split("/")).mapToInt(Integer::parseInt).toArray();
        var page = seal.plan().pages().stream().filter(p -> p.number() == point[0])
                .findFirst().orElseThrow(() -> new Problem(422, "TRACE_INSTANCE"));
        check(point[1] < page.lines().size());
        var line = page.lines().get(point[1]);
        var layout = doc.path("layout");
        var keys = new LinkedHashMap<String, Object>();
        String metric;
        String raw;
        String dataset;
        if (point.length == 4) {
            check(line.plot() != null && line.categories() != null
                    && point[2] < line.categories().size() && point[3] < line.plot().series().size());
            var chart = byId(layout.path("blocks"), line.component());
            check("chart".equals(chart.path("kind").asText()));
            dataset = chart.path("dataset").asText();
            String label = line.categories().get(point[2]);
            check(Collections.frequency(line.categories(), label) == 1);
            keys.put(chart.path("category").asText(), label);
            metric = chart.path("series").path(point[3]).path("measure").asText();
            raw = line.plot().series().get(point[3]).values().get(point[2]);
        } else {
            var box = at(line, point[2]);
            raw = box.raw();
            check(seal.instances() != null);
            var entry = seal.instances().instances().stream()
                    .filter(i -> i.target().equals(box.id()) && i.positions().contains(position))
                    .findFirst().orElseThrow(() -> new Problem(422, "TRACE_INSTANCE"));
            check(!entry.truncated() && entry.container() == -1);
            if ("block".equals(layout.path("kind").asText())) {
                var block = byId(layout.path("blocks"), box.id());
                var axes = block.path("groups");
                int size = axes.size();
                // Block x is a physical track, not a logical field index.
                var columns = line.boxes().stream()
                        .sorted(Comparator.comparingInt(PaperLayout.Box::x)).toList();
                int slot = columns.indexOf(box);
                check("groupedTable".equals(block.path("kind").asText())
                        && entry.ranges().contains("group/" + size)
                        && slot >= size && columns.size() == size + block.path("measures").size());
                dataset = block.path("dataset").asText();
                metric = block.path("measures").path(slot - size).asText();
                for (int i = 0; i < size; i++) keys.put(axes.get(i).path("field").asText(), columns.get(i).raw());
            } else {
                var cells = layout.path("cells");
                var cell = byId(cells, box.id());
                check(box.row() != null && box.column() != null && box.column().isEmpty() && !box.row().isEmpty()
                        && "measure".equals(cell.at("/content/kind").asText()));
                dataset = layout.path("dataset").asText();
                metric = cell.at("/content/measure").asText();
                for (int i = box.row().size() - 1; i >= 0; --i) {
                    cell = byId(cells, cell.at("/scope/left/cell").asText());
                    check("dimension".equals(cell.at("/content/kind").asText()));
                    keys.put(cell.at("/content/field").asText(), box.row().get(i));
                }
                check(keys.size() == box.row().size());
            }
        }
        var measure = byId(doc.path("measures"), metric);
        var ds = (ObjectNode) byId(doc.path("datasets"), dataset).deepCopy();
        check("shared".equals(ds.at("/source/kind").asText())
                && dataset.equals(measure.path("dataset").asText()) && !keys.isEmpty()
                && raw != null && raw.matches("-?[0-9]+(\\.[0-9]+)?"));
        for (var filter : ds.path("filters")) check("literal".equals(filter.at("/value/kind").asText()));
        for (var key : keys.entrySet()) {
            var field = byId(ds.path("fields"), key.getKey());
            check(key.getValue() != null && !"—".equals(key.getValue()) && !key.getValue().toString().isBlank()
                    && "string".equals(field.path("type").asText()));
            ds.withArray("filters").addObject().put("field", key.getKey()).put("operator", "eq")
                    .put("missing", "reject").putObject("value").put("kind", "literal")
                    .put("value", key.getValue().toString());
        }
        var kind = measure.path("kind").asText();
        check("aggregate".equals(kind) || "countRows".equals(kind));
        ds.putObject("_trace").put("field", measure.path("field").asText(""))
                .put("op", "countRows".equals(kind) ? kind : measure.path("op").asText());
        ds.putObject("_instance").put("run", ref.path("run").asText()).put("position", position)
                .put("value", AnalysisConversion.decimal(new BigDecimal(raw)));
        return ds;
    }

    private static PaperLayout.Box at(PaperLayout.Line line, int x) {
        return line.boxes().stream().filter(b -> b.x() == x).findFirst()
                .orElseThrow(() -> new Problem(422, "TRACE_INSTANCE"));
    }
}

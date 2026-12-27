package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.fasterxml.jackson.databind.JsonNode;

import org.apache.poi.ss.util.CellReference;

import java.text.Normalizer;
import java.util.*;

/** Reconstruct the row keys from verified Excel captions, not from the submitted measure. */
final class WorkbookGroups {
    private WorkbookGroups() {}

    private static String normalize(String title) {
        return Normalizer.normalize(title, Normalizer.Form.NFKC)
                .toLowerCase(Locale.ROOT)
                .replaceAll("[\\s_：:()\\-]", "");
    }

    private record Header(String metric, Map<Integer, String> dimensions) {}

    static void check(JsonNode sheet, Map<String, JsonNode> fields) {
        var names = new HashMap<String, Set<String>>();
        for (var f : fields.values()) {
            String id = f.path("id").asText();
            for (String key : List.of(id, f.path("label").asText()))
                if (!key.isBlank())
                    names.computeIfAbsent(normalize(key), k -> new HashSet<>()).add(id);
        }
        var rows = new TreeMap<Integer, TreeMap<Integer, JsonNode>>();
        var merges = new HashMap<String, Integer>();
        for (var m : sheet.path("merges"))
            if (m.path("columnSpan").asInt() == 1)
                merges.put(m.path("anchor").asText(), m.path("rowSpan").asInt());
        for (var cell : sheet.path("checks")) {
            var pos = new CellReference(cell.path("ref").asText());
            rows.computeIfAbsent(pos.getRow(), k -> new TreeMap<>()).put((int) pos.getCol(), cell);
        }
        var headers = new HashMap<Integer, Header>();
        var inherited = new HashMap<Integer, String>();
        var until = new HashMap<Integer, Integer>();
        var signatures = new HashSet<List<String>>();
        for (var row : rows.entrySet()) {
            var dims = new TreeMap<Integer, String>();
            var values = new HashMap<Integer, String>();
            var metricNames = new HashSet<String>();
            boolean unknown = false;
            for (var entry : row.getValue().entrySet()) {
                int col = entry.getKey();
                var cell = entry.getValue();
                var text = cell.at("/content/text").asText().strip();
                if (!text.isEmpty()) {
                    values.put(col, text);
                    inherited.put(col, text);
                    until.put(col, row.getKey() + merges.getOrDefault(cell.path("id").asText(), 1));
                    var ids = names.get(normalize(text));
                    if (ids == null || ids.size() != 1) {
                        unknown = true;
                        continue;
                    }
                    var id = ids.iterator().next();
                    var type = fields.get(id).path("type").asText();
                    if (Set.of("integer", "decimal").contains(type)) {
                        require(metricNames.add(id), 422, "WORKBOOK_GROUP");
                        require(
                                !unknown && new HashSet<>(dims.values()).size() == dims.size(),
                                422,
                                "WORKBOOK_GROUP");
                        headers.put(col, new Header(id, new TreeMap<>(dims)));
                    } else dims.put(col, id);
                    continue;
                }
                if (!cell.has("original") || cell.has("formula")) continue;
                var h = headers.get(col);
                var keys = cell.path("groupMatch");
                if (h == null) {
                    require(keys.isMissingNode(), 422, "WORKBOOK_GROUP");
                    var label = names.get(normalize(values.getOrDefault(col - 1, "")));
                    if (cell.has("field")
                            || (label != null
                                    && label.stream()
                                            .anyMatch(
                                                    id ->
                                                            Set.of("integer", "decimal")
                                                                    .contains(
                                                                            fields.get(id)
                                                                                    .path("type")
                                                                                    .asText())))) {
                        require(
                                label != null && label.equals(Set.of(cell.path("field").asText())),
                                422,
                                "WORKBOOK_GROUP");
                    }
                    continue;
                }
                require(
                        h.metric.equals(cell.path("field").asText())
                                && keys.size() == h.dimensions.size(),
                        422,
                        "WORKBOOK_GROUP");
                var signature = new ArrayList<String>();
                signature.add(h.metric);
                int n = 0;
                for (var d : h.dimensions.entrySet()) {
                    var value =
                            until.getOrDefault(d.getKey(), 0) > row.getKey()
                                    ? inherited.get(d.getKey())
                                    : null;
                    var key = keys.get(n++);
                    require(
                            value != null
                                    && key != null
                                    && d.getValue().equals(key.path("field").asText())
                                    && value.equals(key.path("value").asText()),
                            422,
                            "WORKBOOK_GROUP");
                    signature.add(d.getValue());
                    signature.add(value);
                }
                require(signatures.add(signature), 422, "WORKBOOK_GROUP");
            }
        }
    }
}

package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;

/** Restrict entry to projected model fields. Expressions read earlier columns in this row only. */
final class EntryContract {
    private static final Set<String> NUMERIC = Set.of("decimal", "integer");
    private static final Set<String> SYSTEM =
            Set.of(
                    "id",
                    "pid",
                    "tenant_id",
                    "env_id",
                    "created_at",
                    "created_by",
                    "updated_at",
                    "updated_by",
                    "deleted_flag",
                    "row_version",
                    "version");

    static void validate(
            JsonNode form,
            Map<String, JsonNode> sources,
            Map<String, Map<String, JsonNode>> fields,
            Set<String> cells) {
        require(
                !form.has("workflowKey") || form.path("review").asBoolean(),
                "ENTRY_WORKFLOW_REVIEW",
                "/fill/workflowKey");
        var seen = new HashSet<String>();
        var anchors = new HashSet<String>();
        int i = 0;
        var tables = form.path("tables");
        var root = tables.get(0);
        for (var table : tables) {
            String path = "/fill/tables/" + i++, id = str(table, "dataset");
            require(
                    seen.add(id)
                            && sources.containsKey(id)
                            && "model".equals(sources.get(id).at("/source/kind").asText()),
                    "ENTRY_MODEL",
                    path);
            var columns = new HashSet<String>();
            var types = fields.get(id);
            int j = 0;
            for (var c : table.path("columns")) {
                String field = str(c, "field"), p = path + "/columns/" + j++;
                require(
                        types.containsKey(field)
                                && !SYSTEM.contains(field.toLowerCase(Locale.ROOT))
                                && !field.startsWith("_")
                                && !columns.contains(field),
                        "ENTRY_FIELD",
                        p);
                String type = str(types.get(field), "type");
                if (c.has("cell"))
                    require(
                            cells.contains(str(c, "cell")) && anchors.add(str(c, "cell")),
                            "ENTRY_CELL",
                            p);
                if (c.has("minimum") || c.has("maximum"))
                    require(
                            NUMERIC.contains(type)
                                    && (!c.has("minimum")
                                            || !c.has("maximum")
                                            || c.get("minimum")
                                                            .decimalValue()
                                                            .compareTo(
                                                                    c.get("maximum").decimalValue())
                                                    <= 0),
                            "ENTRY_RANGE",
                            p);
                if (c.has("choices")) require(type.equals("string"), "ENTRY_CHOICES", p);
                if (c.has("formula")) {
                    require(NUMERIC.contains(type) && !c.has("initial"), "ENTRY_FORMULA", p);
                    for (String operand : List.of("left", "right")) {
                        String k = str(c.get("formula"), operand);
                        require(
                                columns.contains(k) && NUMERIC.contains(str(types.get(k), "type")),
                                "ENTRY_FORMULA",
                                p);
                    }
                }
                columns.add(field);
            }
            if (table.has("unique"))
                require(columns.contains(str(table, "unique")), "ENTRY_UNIQUE", path);
            if (table.has("link")) {
                String master = table.at("/link/master").asText(),
                        detail = table.at("/link/detail").asText();
                require(
                        i > 1
                                && root.path("single").asBoolean()
                                && columns.contains(detail)
                                && root.path("columns").findValuesAsText("field").contains(master)
                                && types.get(detail)
                                        .path("type")
                                        .equals(
                                                fields.get(str(root, "dataset"))
                                                        .get(master)
                                                        .path("type")),
                        "ENTRY_LINK",
                        path);
                for (var c : table.path("columns"))
                    if (detail.equals(str(c, "field")))
                        require(!c.has("formula") && !c.has("initial"), "ENTRY_LINK", path);
            }
        }
    }
}

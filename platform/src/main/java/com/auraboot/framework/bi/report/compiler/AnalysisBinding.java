package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;

/** Ordered BI result keys are independent of labels and the JSON order of returned rows. */
public final class AnalysisBinding {
    private AnalysisBinding() {}

    public static List<String> columns(JsonNode query, String pointer) {
        var keys = new ArrayList<String>();
        boolean semantic = query.has("semanticModelCode");
        require(semantic || !query.has("timeRange"), "ANALYSIS_TIME_RANGE", pointer);
        query.path("dimensions").forEach(d -> keys.add(d.asText()));
        for (var metric : query.path("metrics")) {
            String field = metric.path("field").asText();
            String alias = metric.path("alias").asText(semantic ? field :
                    field + "_" + metric.path("aggregation").asText());
            require(!semantic || alias.equals(field), "ANALYSIS_ALIAS", pointer);
            keys.add(alias);
        }
        var seen = new HashSet<String>();
        for (String key : keys) {
            require(seen.add(key.toLowerCase(Locale.ROOT)), "ANALYSIS_DUPLICATE", pointer);
        }
        return List.copyOf(keys);
    }

    static void validate(JsonNode ds, String pointer) {
        var query = ds.at("/source/query");
        var keys = columns(query, pointer + "/source/query");
        int dimensions = query.path("dimensions").size();
        var fields = ds.path("fields");
        require(fields.size() == keys.size() + 1 && ds.path("grain").size() == 1
                && ds.at("/grain/0").asText().equals("position"), "ANALYSIS_SHAPE", pointer);
        for (int i = 0; i < fields.size(); i++) {
            String id = i == 0 ? "position" : "value" + i;
            String type = i == 0 ? "integer" : i <= dimensions ? "string" : "decimal";
            require(id.equals(fields.get(i).path("id").asText())
                    && type.equals(fields.get(i).path("type").asText()), "ANALYSIS_FIELD", pointer);
        }
    }
}

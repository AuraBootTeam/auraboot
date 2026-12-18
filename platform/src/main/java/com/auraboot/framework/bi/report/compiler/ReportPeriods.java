package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;

import java.time.*;

/**
 * Inclusive periods in the report calendar. The anchor is part of the revision for repeatable runs.
 */
public final class ReportPeriods {
    private ReportPeriods() {}

    public static JsonNode interval(JsonNode spec, LocalDate day, int shift) {
        String unit = spec.path("unit").asText();
        LocalDate start, end;
        if (unit.equals("day")) start = end = day.plusDays(shift);
        else {
            int months =
                    switch (unit) {
                        case "year", "fiscalYear" -> 12;
                        case "quarter", "fiscalQuarter" -> 3;
                        default -> 1;
                    };
            int first = unit.startsWith("fiscal") ? spec.path("firstMonth").asInt() : 1;
            int phase = Math.floorMod(day.getMonthValue() - first, months);
            start = day.withDayOfMonth(1).minusMonths(phase).plusMonths((long) months * shift);
            end = start.plusMonths(months).minusDays(1);
        }
        require(start.getYear() >= 1 && end.getYear() <= 9999, "PERIOD_BOUNDARY", "/parameters");
        return JsonNodeFactory.instance
                .objectNode()
                .put("start", start.toString())
                .put("end", end.toString());
    }

    public static JsonNode preset(JsonNode def) {
        var p = def.path("period");
        if (!p.has("anchor")) return def.path("default");
        try {
            var day = LocalDate.parse(p.path("anchor").asText());
            require(day.getYear() >= 1 && day.getYear() <= 9999, "PERIOD_ANCHOR", "/parameters");
            if (p.has("formula"))
                day =
                        PeriodFormula.evaluate(
                                p.path("formula").asText(), day, p.path("firstMonth").asInt());
            return interval(p, day, p.path("offset").asInt());
        } catch (DateTimeException e) {
            require(false, "PERIOD_ANCHOR", "/parameters");
            throw e;
        }
    }

    static void validate(JsonNode def) {
        var p = def.path("period");
        require(
                !def.path("readOnly").asBoolean() || !preset(def).isMissingNode(),
                "PARAMETER_DEFAULT",
                "/parameters");
        if (!p.isMissingNode()) {
            require(
                    !def.has("default")
                            && ((!p.has("offset") && !p.has("formula")) || p.has("anchor")),
                    "PERIOD_DEFAULT",
                    "/parameters");
            preset(def);
        }
    }
}

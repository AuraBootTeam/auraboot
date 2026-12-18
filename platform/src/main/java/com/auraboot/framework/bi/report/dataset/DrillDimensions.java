package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.meta.dto.AggregateQueryRequest.FilterConfig;
import com.auraboot.framework.semantic.dto.SemanticModelDTO;

import java.time.*;
import java.util.*;

/** Translate published calendar levels to bounded predicates on the actual time dimension. */
record DrillDimensions(
        List<String> available,
        List<FilterConfig> predicates,
        boolean expandable,
        boolean calendar) {
    private static final List<String> LEVELS = List.of("year", "quarter", "month", "week", "day");

    static DrillDimensions resolve(SemanticModelDTO definition, SemanticDrill.DrillRequest input) {
        return resolve(definition, input, null);
    }

    static DrillDimensions resolve(
            SemanticModelDTO definition, SemanticDrill.DrillRequest input, Set<String> visible) {
        var remaining = new HashMap<>(input.filters());
        var options = new ArrayList<String>();
        var filters = new ArrayList<FilterConfig>();
        var next = new HashSet<String>();
        boolean calendar = false;
        for (var dimension : definition.getDimensions()) {
            var code = dimension.getCode();
            if (visible != null && !visible.contains(code)) continue;
            if ("categorical".equals(dimension.getType())) {
                if (remaining.containsKey(code)) {
                    var v = remaining.remove(code);
                    require(v != null && !v.isBlank(), 422, "SEMANTIC_FILTER");
                    filters.add(predicate(code, "eq", v));
                } else {
                    options.add(code);
                    if (!code.equals(input.dimension())) next.add(code);
                }
            } else if ("time".equals(dimension.getType()) && dimension.getTimeGrains() != null) {
                var levels = new ArrayList<String>();
                LocalDate start = null, end = null;
                for (var grain : LEVELS) {
                    if (!dimension.getTimeGrains().contains(grain)) continue;
                    var key = code + "__" + grain;
                    if (!remaining.containsKey(key)) {
                        levels.add(key);
                        continue;
                    }
                    levels.clear();
                    var lower = date(remaining.remove(key));
                    var upper = upperBound(lower, grain);
                    if (start == null || lower.isAfter(start)) start = lower;
                    if (end == null || upper.isBefore(end)) end = upper;
                }
                if (start != null) {
                    require(start.isBefore(end), 422, "SEMANTIC_PERIOD");
                    filters.add(predicate(code, "gte", start));
                    filters.add(predicate(code, "lt", end));
                }
                options.addAll(levels);
                int selected = levels.indexOf(input.dimension());
                if (selected >= 0) calendar = true;
                next.addAll(levels.subList(selected + 1, levels.size()));
            }
        }
        require(remaining.isEmpty(), 422, "SEMANTIC_FILTER");
        require(
                input.dimension() == null || options.contains(input.dimension()),
                422,
                "SEMANTIC_DIMENSION");
        return new DrillDimensions(options, filters, !next.isEmpty(), calendar);
    }

    private static FilterConfig predicate(String field, String operator, Object value) {
        var f = new FilterConfig();
        f.setField(field);
        f.setOperator(operator);
        f.setValue(value);
        return f;
    }

    private static LocalDate date(String text) {
        try {
            require(text != null && text.length() == 10, 422, "SEMANTIC_PERIOD");
            var d = LocalDate.parse(text);
            require(d.getYear() > 0, 422, "SEMANTIC_PERIOD");
            return d;
        } catch (DateTimeException ex) {
            throw new Problem(422, "SEMANTIC_PERIOD");
        }
    }

    static LocalDate upperBound(LocalDate start, String grain) {
        boolean aligned =
                switch (grain) {
                    case "year" -> start.getDayOfYear() == 1;
                    case "quarter" ->
                            start.getDayOfMonth() == 1 && (start.getMonthValue() - 1) % 3 == 0;
                    case "month" -> start.getDayOfMonth() == 1;
                    case "week" -> start.getDayOfWeek() == DayOfWeek.MONDAY;
                    case "day" -> true;
                    default -> false;
                };
        require(aligned, 422, "SEMANTIC_PERIOD");
        return switch (grain) {
            case "year" -> start.plusYears(1);
            case "quarter" -> start.plusMonths(3);
            case "month" -> start.plusMonths(1);
            case "week" -> start.plusWeeks(1);
            default -> start.plusDays(1);
        };
    }

    String member(Object value) {
        if (value == null) return null;
        if (!calendar) return value.toString();
        return date(value.toString().replaceFirst("T00:00:00$", "")).toString();
    }
}

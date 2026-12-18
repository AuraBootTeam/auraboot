package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.auraboot.framework.bi.report.dataset.Lookup.Table;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.util.*;
import java.util.function.Supplier;

/** Immutable, row-major results, stable ordering and first-occurrence deduplication. */
final class ArrayFunctions {
    private static Object key(Object v) {
        if (v instanceof BigDecimal n) return n.stripTrailingZeros();
        return v instanceof String s ? s.toUpperCase(Locale.ROOT) : v;
    }

    private static Table transpose(Table t) {
        var rows = new ArrayList<Object>(t.values().size());
        for (int i = 0; i < t.columns(); i++)
            for (int j = 0; j < t.rows(); j++) rows.add(t.values().get(j * t.columns() + i));
        return new Table(t.columns(), t.rows(), rows);
    }

    private static List<Object> row(Table t, int i) {
        return t.values().subList(i * t.columns(), (i + 1) * t.columns());
    }

    private static Table select(Table t, List<Integer> indices) {
        check(!indices.isEmpty(), "ARRAY_EMPTY");
        var values = new ArrayList<Object>();
        for (var index : indices) values.addAll(row(t, index));
        return new Table(indices.size(), t.columns(), values);
    }

    static Table transform(JsonNode n, Table input) {
        boolean byColumn = n.path("byColumn").asBoolean();
        var t = byColumn ? transpose(input) : input;
        List<Integer> selected = new ArrayList<>();
        if ("unique".equals(n.path("op").asText())) {
            var first = new LinkedHashMap<List<Object>, Integer>();
            for (int i = 0; i < t.rows(); i++) {
                var key = row(t, i).stream().map(ArrayFunctions::key).toList();
                if (first.putIfAbsent(key, i) != null && n.path("once").asBoolean())
                    first.put(key, -1);
            }
            for (int i : first.values()) if (i >= 0) selected.add(i);
        } else {
            int column = n.path("index").asInt(1) - 1, order = n.path("order").asInt(1);
            check(column >= 0 && column < t.columns(), "SORT_INDEX");
            for (int i = 0; i < t.rows(); i++) selected.add(i);
            selected.sort(
                    (a, b) -> {
                        Object x = t.values().get(a * t.columns() + column),
                                y = t.values().get(b * t.columns() + column);
                        if (x == null || y == null) return x == y ? 0 : x == null ? 1 : -1;
                        return order * Integer.signum(Lookup.compare(x, y));
                    });
        }
        var result = select(t, selected);
        return byColumn ? transpose(result) : result;
    }

    static Table filter(
            Table input,
            Table mask,
            String comparison,
            Object criterion,
            Supplier<Object> fallback) {
        boolean horizontal =
                mask.rows() == 1 && mask.columns() == input.columns() && mask.columns() > 1;
        check(horizontal || (mask.columns() == 1 && mask.rows() == input.rows()), "FILTER_SHAPE");
        List<Integer> selected = new ArrayList<>();
        for (int i = 0; i < mask.values().size(); i++) {
            Object value = mask.values().get(i);
            int c = Lookup.compare(value, criterion);
            boolean include =
                    switch (comparison) {
                        case "eq" -> c == 0;
                        case "ne" -> c != 0;
                        case "lt" -> c < 0;
                        case "le" -> c <= 0;
                        case "gt" -> c > 0;
                        case "ge" -> c >= 0;
                        default ->
                                Boolean.TRUE.equals(value)
                                        || value instanceof BigDecimal v && v.signum() != 0;
                    };
            if (include) selected.add(i);
        }
        if (selected.isEmpty() && fallback != null)
            return new Table(1, 1, Collections.singletonList(fallback.get()));
        return horizontal ? transpose(select(transpose(input), selected)) : select(input, selected);
    }
}

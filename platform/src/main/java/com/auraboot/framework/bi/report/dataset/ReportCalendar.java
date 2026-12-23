package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.math.*;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;

/** Sparse calendar. Only current rows create members. History is never returned to clients. */
public final class ReportCalendar {
    @Schema(name = "ReportCalendarSeries")
    public record Series(
            List<Object> key, List<String> values, Map<String, List<String>> windows) {}

    public record Grid(List<String> months, List<Series> rows) {}

    private final Map<List<Object>, Map<YearMonth, BigDecimal>> rows = new LinkedHashMap<>();
    private final List<JsonNode> windows = new ArrayList<>();
    private final List<YearMonth> months = new ArrayList<>();
    private final Set<YearMonth> lookback = new TreeSet<>();
    private final MathContext math;
    private final String master;
    private final List<String> keys;
    private final int limit;
    private String date, period, value;
    private final List<ReportCalendar> additional = new ArrayList<>();

    ReportCalendar(ReportCompiler.Plan plan, Map<String, Object> params, DatasetReducer reducer) {
        this(plan, params, reducer, null);
    }

    private ReportCalendar(
            ReportCompiler.Plan plan,
            Map<String, Object> params,
            DatasetReducer reducer,
            String filter) {
        var root = plan.steps().getLast().spec();
        master = root.at("/layout/dataset").asText();
        keys = reducer.subtotalKeys(master);
        math =
                new MathContext(
                        38,
                        "halfEven".equals(root.at("/policy/rounding").asText())
                                ? RoundingMode.HALF_EVEN
                                : RoundingMode.HALF_UP);
        limit = Math.min(4096, root.at("/execution/maxWindow").asInt(4096));
        Map<String, JsonNode> axes = new HashMap<>(),
                cells = new HashMap<>(),
                measures = new HashMap<>();
        for (var step : plan.steps()) {
            var spec = step.spec();
            var id = spec.path("id").asText();
            switch (step.op()) {
                case AXIS -> axes.put(id, spec);
                case CELL -> cells.put(id, spec.path("content"));
                case MEASURE -> measures.put(id, spec);
                case WINDOW -> windows.add(spec);
                default -> {}
            }
        }
        if (windows.isEmpty()) return;
        if (filter == null) {
            var inputs =
                    windows.stream().map(w -> w.at("/content/input").asText()).distinct().toList();
            check(inputs.size() <= 16, "WINDOW_INPUT_LIMIT");
            for (var other : inputs.subList(1, inputs.size()))
                additional.add(new ReportCalendar(plan, params, reducer, other));
            windows.removeIf(w -> !inputs.getFirst().equals(w.at("/content/input").asText()));
        } else windows.removeIf(w -> !filter.equals(w.at("/content/input").asText()));
        var first = windows.getFirst().path("content");
        var axis = axes.get(first.path("axis").asText());
        check(axis != null && "calendar".equals(axis.path("domain").asText()), "WINDOW_AXIS");
        date = axis.path("field").asText();
        period = axis.path("period").asText();
        var input = cells.get(first.path("input").asText());
        check(input != null && input.has("measure"), "WINDOW_INPUT");
        var measure = measures.get(input.path("measure").asText());
        check(measure != null && master.equals(measure.path("dataset").asText()), "WINDOW_MEASURE");
        value =
                measure.has("metricCode")
                        ? measure.path("id").asText()
                        : measure.path("field").asText();
        check(
                measure.has("metricCode") || "sum".equals(measure.path("op").asText()),
                "WINDOW_AGGREGATION");
        check(params.get(period) instanceof Map, "WINDOW_PERIOD");
        var range = (Map<?, ?>) params.get(period);
        var start = YearMonth.from((LocalDate) range.get("start"));
        var end = YearMonth.from((LocalDate) range.get("end"));
        long count = ChronoUnit.MONTHS.between(start, end) + 1;
        check(count > 0 && count <= limit, "WINDOW_LIMIT");
        for (long i = 0; i < count; i++) months.add(start.plusMonths(i));
        for (var w : windows) {
            var n = w.path("content");
            check(
                    first.path("axis").equals(n.path("axis"))
                            && first.path("input").equals(n.path("input")),
                    "WINDOW_BINDING");
            var op = n.path("operation");
            var partition = names(n.path("partitionBy"), null);
            if ("rank".equals(op.path("op").asText())) {
                check(
                        partition.stream().allMatch(f -> keys.contains(f) || date.equals(f))
                                && n.path("orderBy").equals(first.path("input")),
                        "RANK_PARTITION");
            } else
                check(
                        partition.equals(keys) && date.equals(n.path("orderBy").asText()),
                        "WINDOW_PARTITION");
            if ("growth".equals(op.path("op").asText())) {
                for (var month : positions(n)) {
                    var prev = month.minusMonths(op.path("months").asLong());
                    if (prev.isBefore(start)) lookback.add(prev);
                }
            } else if (isCalendarFrame(op)) {
                // Only the first requested frame can reach furthest into history.
                var frame = frameStart(positions(n).getFirst(), op);
                for (var m = frame; m.isBefore(start); m = m.plusMonths(1)) lookback.add(m);
            }
        }
        for (var other : additional) {
            check(
                    Objects.equals(date, other.date) && Objects.equals(period, other.period),
                    "WINDOW_AXIS");
            lookback.addAll(other.lookback);
        }
    }

    private static boolean isCalendarFrame(JsonNode op) {
        var name = op.path("op").asText();
        return "movingAverage".equals(name) || "yearToDate".equals(name);
    }

    private static YearMonth frameStart(YearMonth month, JsonNode op) {
        if ("movingAverage".equals(op.path("op").asText())) {
            int width = op.path("months").asInt();
            check(width >= 1 && width <= 36, "WINDOW_MONTHS");
            return month.minusMonths(width - 1L);
        }
        int start = op.path("startMonth").asInt();
        check(start >= 1 && start <= 12, "WINDOW_YEAR_START");
        return month.minusMonths(Math.floorMod(month.getMonthValue() - start, 12));
    }

    // A candidate interval, not a claim that every month held a value.
    static String scope(JsonNode op, List<String> visible, int i, boolean missing) {
        var month = YearMonth.parse(visible.get(i));
        var first = YearMonth.parse(visible.getFirst());
        var end = month;
        String name = op.path("op").asText();
        switch (name) {
            case "movingAverage", "yearToDate" -> first = frameStart(month, op);
            case "growth" -> first = month.minusMonths(op.path("months").asInt());
            case "rank" -> first = month;
            case "nth" -> {
                first = first.plusMonths(op.path("index").asInt() - 1L);
                end = first.isAfter(month) ? null : first;
            }
            case "lag" -> {
                int offset = op.path("offset").asInt();
                end = i < offset ? null : month.minusMonths(offset);
                if (!op.path("skipNulls").asBoolean() && end != null) first = end;
            }
            case "runningSum" -> { }
            default -> throw new IllegalArgumentException("WINDOW_OP");
        }
        return "window/" + name + "/" + month + "/" + (end == null ? "-/-" : first + "/" + end)
                + "/" + (missing ? "null" : "value");
    }

    private BigDecimal frameValue(Map<YearMonth, BigDecimal> series, YearMonth month, JsonNode op) {
        var total = BigDecimal.ZERO;
        int count = 0;
        for (var m = frameStart(month, op); !m.isAfter(month); m = m.plusMonths(1)) {
            var amount = series.get(m);
            if (amount == null) continue;
            total = total.add(amount, math);
            count++;
        }
        if (count == 0) return null;
        return "movingAverage".equals(op.path("op").asText())
                ? total.divide(BigDecimal.valueOf(count), math)
                : total;
    }

    private List<YearMonth> positions(JsonNode n) {
        return "current".equals(n.path("at").asText()) ? months : List.of(months.getLast());
    }

    boolean applies(String id) {
        return !windows.isEmpty() && master.equals(id);
    }

    Map<String, Object> history(String id, Map<String, Object> params) {
        if (!applies(id) || lookback.isEmpty() || rows.isEmpty()) return Map.of();
        var result = new HashMap<>(params);
        result.put(
                period,
                Map.of(
                        "start",
                        Collections.min(lookback).atDay(1),
                        "end",
                        Collections.max(lookback).atEndOfMonth()));
        return result;
    }

    void accept(String id, Map<String, Object> row, boolean historical) {
        if (!applies(id)) return;
        for (var other : additional) other.accept(id, row, historical);
        var key = DatasetReducer.key(row, keys);
        check(row.get(date) instanceof LocalDate, "WINDOW_DATE");
        var month = YearMonth.from((LocalDate) row.get(date));
        if (historical && (!lookback.contains(month) || !rows.containsKey(key))) return;
        if (!historical && !months.contains(month)) return;
        var series = rows.computeIfAbsent(key, k -> new HashMap<>());
        check((long) rows.size() * months.size() <= limit, "WINDOW_LIMIT");
        var amount = (BigDecimal) typed(row.get(value), "decimal");
        if (amount != null) series.merge(month, amount, (a, b) -> a.add(b, math));
    }

    private BigDecimal evaluate(List<Object> key, YearMonth month, JsonNode n) {
        var op = n.path("operation");
        var series = rows.get(key);
        var current = series.get(month);
        int i = months.indexOf(month);
        return switch (op.path("op").asText()) {
            case "nth" -> {
                int nth = op.path("index").asInt() - 1;
                yield nth >= 0 && nth <= i ? series.get(months.get(nth)) : null;
            }
            case "lag" -> {
                BigDecimal prior = null;
                int left = op.path("offset").asInt();
                for (int p = i - 1; p >= 0; p--) {
                    var candidate = series.get(months.get(p));
                    if (candidate == null && op.path("skipNulls").asBoolean()) continue;
                    if (--left == 0) {
                        prior = candidate;
                        break;
                    }
                }
                yield prior;
            }
            case "growth" -> {
                var prior = series.get(month.minusMonths(op.path("months").asInt()));
                yield prior == null || prior.signum() == 0 || current == null
                        ? null
                        : current.subtract(prior, math).divide(prior, math);
            }
            case "movingAverage", "yearToDate" -> frameValue(series, month, op);
            case "runningSum" ->
                    months.subList(0, i + 1).stream()
                            .map(series::get)
                            .filter(Objects::nonNull)
                            .reduce((a, b) -> a.add(b, math))
                            .orElse(null);
            case "rank" -> {
                if (current == null) yield null;
                var dims =
                        names(n.path("partitionBy"), null).stream()
                                .filter(f -> !f.equals(date))
                                .map(keys::indexOf)
                                .toList();
                int direction = "desc".equals(op.path("direction").asText()) ? 1 : -1;
                var ahead =
                        rows.entrySet().stream()
                                .filter(
                                        e ->
                                                dims.stream()
                                                        .allMatch(
                                                                k ->
                                                                        key.get(k)
                                                                                .equals(
                                                                                        e.getKey()
                                                                                                .get(
                                                                                                        k))))
                                .map(e -> e.getValue().get(month))
                                .filter(Objects::nonNull)
                                .filter(v -> direction * v.compareTo(current) > 0);
                yield BigDecimal.valueOf(
                        1
                                + ("dense".equals(op.path("ties").asText())
                                                ? ahead.map(BigDecimal::stripTrailingZeros)
                                                        .distinct()
                                                : ahead)
                                        .count());
            }
            default -> throw new IllegalArgumentException("WINDOW_OPERATION");
        };
    }

    static String decimal(BigDecimal x) {
        return x == null ? null : x.stripTrailingZeros().toPlainString();
    }

    Grid finish() {
        var output = new ArrayList<Series>();
        Map<List<Object>, Map<String, List<String>>> otherWindows = new HashMap<>();
        for (var other : additional)
            for (var series : other.finish().rows())
                otherWindows
                        .computeIfAbsent(series.key(), k -> new LinkedHashMap<>())
                        .putAll(series.windows());
        rows.forEach(
                (key, series) -> {
                    var values = months.stream().map(m -> decimal(series.get(m))).toList();
                    Map<String, List<String>> calculated = new LinkedHashMap<>();
                    for (var w : windows) {
                        var n = w.path("content");
                        calculated.put(
                                w.path("id").asText(),
                                positions(n).stream()
                                        .map(m -> decimal(evaluate(key, m, n)))
                                        .toList());
                    }
                    calculated.putAll(otherWindows.getOrDefault(key, Map.of()));
                    output.add(new Series(key, values, calculated));
                });
        return new Grid(months.stream().map(YearMonth::toString).toList(), output);
    }
}

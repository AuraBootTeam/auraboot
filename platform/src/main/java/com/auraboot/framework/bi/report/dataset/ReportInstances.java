package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;

/**
 * Compute logical instances in IR order. Coordinate modes affect editing only. At execution,
 * projection matches all common dimension keys.
 */
final class ReportInstances {
    record Cell(String id, List<Object> row, List<Object> column, String value) {}

    private record Shape(List<String> down, List<String> across) {
        List<String> fields() {
            var out = new ArrayList<>(down);
            out.addAll(across);
            return out;
        }
    }

    private final Map<String, JsonNode> cells = new LinkedHashMap<>();
    private final Map<String, JsonNode> bands = new LinkedHashMap<>(),
            axes = new LinkedHashMap<>(),
            relations = new HashMap<>();
    private final Map<String, Shape> shapes = new HashMap<>();
    private final Map<String, List<Map<String, Object>>> facts = new HashMap<>();
    private final Map<String, Map<List<Object>, BigDecimal>> computed = new HashMap<>();
    private final List<Cell> output = new ArrayList<>();
    private final DatasetReducer reducer;
    private final String master;
    private final List<String> rows, columns;
    private final JsonNode policy;
    private final int cap;
    private long work = 4000000;
    private final Map<String, Object> params;

    ReportInstances(ReportCompiler.Plan plan, DatasetReducer reducer, Map<String, Object> params) {
        this.reducer = reducer;
        this.params = params;
        var root = plan.steps().getLast().spec();
        master = root.at("/layout/dataset").asText();
        policy = root.path("policy");
        rows = names(root.at("/layout/rows"), "id");
        columns = names(root.at("/layout/columns"), "id");
        cap = Math.min(120000, root.at("/execution/maxStored").asInt(120000));
        for (var step : plan.steps()) {
            var n = step.spec();
            var id = n.path("id").asText();
            switch (step.op()) {
                case CELL, WINDOW -> cells.put(id, n);
                case BAND -> bands.put(id, n);
                case AXIS -> axes.put(id, n);
                case GROUP -> relations.put(id, n);
                default -> {}
            }
        }
    }

    void add(String dataset, Map<String, Object> row) {
        if (!cells.isEmpty()) facts.computeIfAbsent(dataset, x -> new ArrayList<>()).add(row);
    }

    private void spend(long n) {
        work -= n;
        check(work >= 0, "INSTANCE_WORK_LIMIT");
    }

    private List<String> inherited(JsonNode c, String side) {
        var parent = c.path("scope").path(side);
        boolean down = side.equals("left");
        String id = parent.path("cell").asText();
        if ("auto".equals(parent.path("mode").asText())) {
            var tracks = down ? columns : rows;
            String coordinate = down ? "column" : "row", fixed = down ? "row" : "column";
            int nearest = -1, here = tracks.indexOf(c.path(coordinate).asText());
            for (var other : cells.values()) {
                if (!other.path(fixed).equals(c.path(fixed))) continue;
                if (!(down ? "down" : "right").equals(other.at("/content/expand").asText()))
                    continue;
                int at = tracks.indexOf(other.path(coordinate).asText());
                if (at > nearest && at < here) {
                    nearest = at;
                    id = other.path("id").asText();
                }
            }
        }
        if (id.isBlank()) return List.of();
        var shape = shape(id);
        return down ? shape.down : shape.across;
    }

    private final Set<String> visiting = new HashSet<>();

    private Shape shape(String id) {
        if (shapes.containsKey(id)) return shapes.get(id);
        check(
                visiting.add(id) && visiting.size() <= 64 && cells.containsKey(id),
                "INSTANCE_PARENT");
        var c = cells.get(id);
        var n = c.path("content");
        var down = new LinkedHashSet<String>();
        var across = new LinkedHashSet<String>();
        int position = rows.indexOf(c.path("row").asText());
        for (var band : bands.values()) {
            if (position >= rows.indexOf(band.path("firstRow").asText())
                    && position <= rows.indexOf(band.path("lastRow").asText())) {
                down.add(cells.get(band.path("anchor").asText()).at("/content/field").asText());
            }
        }
        down.addAll(inherited(c, "left"));
        across.addAll(inherited(c, "top"));
        if ("dimension".equals(n.path("kind").asText()))
            ("down".equals(n.path("expand").asText()) ? down : across)
                    .add(n.path("field").asText());
        if ("axisMember".equals(n.path("kind").asText()))
            across.add(axes.get(n.path("axis").asText()).path("field").asText());
        check(Collections.disjoint(down, across), "INSTANCE_AXIS");
        var shape = new Shape(List.copyOf(down), List.copyOf(across));
        shapes.put(id, shape);
        visiting.remove(id);
        return shape;
    }

    private Set<List<Object>> domain(List<Map<String, Object>> data, List<String> fields) {
        if (fields.isEmpty()) return Set.of(List.of());
        spend(data.size());
        var out = new LinkedHashSet<List<Object>>();
        for (var row : data) out.add(DatasetReducer.key(row, fields));
        return out;
    }

    private final Map<String, Map<List<Object>, Map<String, BigDecimal>>> subtotals =
            new HashMap<>();

    private Map<List<Object>, Map<String, BigDecimal>> summarize(Shape shape) {
        var fields = shape.fields();
        return subtotals.computeIfAbsent(
                String.join("/", fields),
                ignored -> {
                    Map<List<Object>, DatasetReducer.Bucket> grouped = new LinkedHashMap<>();
                    var measures = reducer.measures(master);
                    var data = facts.getOrDefault(master, List.of());
                    spend((long) data.size() * measures.size());
                    for (var row : data) {
                        var key = DatasetReducer.key(row, fields);
                        grouped.computeIfAbsent(key, k -> new DatasetReducer.Bucket(measures))
                                .add(row);
                    }
                    Map<List<Object>, Map<String, BigDecimal>> result = new HashMap<>();
                    grouped.forEach(
                            (key, b) -> {
                                var amounts = reducer.level(master, fields, key, b);
                                reducer.calculate(amounts, false);
                                result.put(key, amounts);
                            });
                    return result;
                });
    }

    private List<BigDecimal> project(JsonNode ref, Map<String, Object> context) {
        if ("range".equals(ref.path("kind").asText())) {
            var start = cells.get(ref.at("/start/cell").asText());
            var end = cells.get(ref.at("/end/cell").asText());
            check(start != null && end != null, "RANGE_ENDPOINT");
            int r1 = rows.indexOf(start.path("row").asText()),
                    r2 = rows.indexOf(end.path("row").asText());
            int c1 = columns.indexOf(start.path("column").asText()),
                    c2 = columns.indexOf(end.path("column").asText());
            var out = new ArrayList<BigDecimal>();
            for (var cell : cells.values()) {
                int r = rows.indexOf(cell.path("row").asText()),
                        c = columns.indexOf(cell.path("column").asText());
                if (r >= Math.min(r1, r2)
                        && r <= Math.max(r1, r2)
                        && c >= Math.min(c1, c2)
                        && c <= Math.max(c1, c2))
                    out.addAll(projectId(cell.path("id").asText(), context));
            }
            return out;
        }
        return projectId(ref.path("cell").asText(), context);
    }

    private List<BigDecimal> projectId(String id, Map<String, Object> context) {
        check(computed.containsKey(id), "UNBOUND_REFERENCE");
        var target = computed.get(id);
        var dims = shape(id).fields();
        if (context.keySet().containsAll(dims)) {
            spend(1);
            return Collections.singletonList(target.get(DatasetReducer.key(context, dims)));
        }
        spend(target.size());
        var out = new ArrayList<BigDecimal>();
        outer:
        for (var entry : target.entrySet()) {
            for (int i = 0; i < dims.size(); i++) {
                String field = dims.get(i);
                if (context.containsKey(field) && !context.get(field).equals(entry.getKey().get(i)))
                    continue outer;
            }
            out.add(entry.getValue());
        }
        return out;
    }

    List<Cell> finish(DatasetReducer.Result result, ReportCalendar.Grid calendar) {
        if (cells.isEmpty()) return List.of();
        Map<List<Object>, Map<String, BigDecimal>> detail = new HashMap<>();
        result.groups().forEach(g -> detail.put(g.key(), g.values()));
        Map<List<Object>, ReportCalendar.Series> series = new HashMap<>();
        calendar.rows().forEach(s -> series.put(s.key(), s));
        for (var entry : cells.entrySet()) {
            String id = entry.getKey();
            var cell = entry.getValue();
            var n = cell.path("content");
            var kind = n.path("kind").asText();
            if ("subreport".equals(kind)) continue;
            var shape = shape(id);
            var fields = shape.fields();
            var data = facts.getOrDefault(master, List.of());
            Map<List<Object>, Map<String, Object>> lines = new HashMap<>();
            if (!reducer.subtotalKeys(master).containsAll(shape.down) && !bands.isEmpty()) {
                var relation = relations.get(n.path("relation").asText());
                if (relation == null)
                    for (var b : bands.values())
                        if (id.equals(b.path("anchor").asText()))
                            relation = relations.get(b.path("relation").asText());
                check(relation != null, "DETAIL_SCOPE");
                var rel = relation;
                data = new ArrayList<>();
                for (var raw : facts.getOrDefault(rel.path("dataset").asText(), List.of())) {
                    var row = new HashMap<>(raw);
                    for (var key : rel.path("keys"))
                        row.put(key.path("master").asText(), raw.get(key.path("detail").asText()));
                    if (!detail.containsKey(DatasetReducer.key(row, reducer.subtotalKeys(master))))
                        continue;
                    data.add(row);
                    lines.put(DatasetReducer.key(row, shape.down), row);
                }
            }
            var down = domain(data, shape.down);
            var across = domain(data, shape.across);
            if (!calendar.months().isEmpty()
                    && !shape.across.isEmpty()
                    && axes.values().stream()
                            .anyMatch(
                                    a -> shape.across.equals(List.of(a.path("field").asText())))) {
                across = new LinkedHashSet<>();
                for (var month : calendar.months()) {
                    var day = YearMonth.parse(month).atDay(1);
                    if ("quarter".equals(n.path("level").asText()))
                        day = day.withMonth(1 + 3 * ((day.getMonthValue() - 1) / 3));
                    across.add(List.of(day));
                }
            }
            check((long) down.size() * across.size() + output.size() <= cap, "INSTANCE_LIMIT");
            var expression = n.has("expr") ? new ReportFormula(n.path("expr"), policy) : null;
            Map<List<Object>, BigDecimal> values = new LinkedHashMap<>();
            for (var row : down)
                for (var col : across) {
                    var key = new ArrayList<Object>(row);
                    key.addAll(col);
                    var context = new LinkedHashMap<String, Object>();
                    for (int i = 0; i < fields.size(); i++) context.put(fields.get(i), key.get(i));
                    Object value =
                            switch (kind) {
                                case "text" -> n.path("text").asText();
                                case "parameter" -> params.get(n.path("param").asText());
                                case "number" -> new BigDecimal(n.path("value").asText());
                                case "dimension", "bandMember" ->
                                        context.get(n.path("field").asText());
                                case "axisMember" -> col.getLast();
                                case "detailField" -> lines.get(row).get(n.path("field").asText());
                                case "detailAggregate" ->
                                        detail.get(row).get(n.path("measure").asText());
                                case "measure" ->
                                        summarize(shape)
                                                .getOrDefault(key, Map.of())
                                                .get(n.path("measure").asText());
                                case "window" -> {
                                    var list = series.get(row).windows().get(id);
                                    int i =
                                            col.isEmpty()
                                                    ? list.size() - 1
                                                    : calendar.months()
                                                            .indexOf(
                                                                    YearMonth.from(
                                                                                    (LocalDate)
                                                                                            col
                                                                                                    .getLast())
                                                                            .toString());
                                    yield typed(list.get(i), "decimal");
                                }
                                case "formula" ->
                                        expression.evaluate(
                                                new ReportFormula.Scope() {
                                                    public BigDecimal measure(String metric) {
                                                        return null;
                                                    }

                                                    public List<BigDecimal> resolve(
                                                            JsonNode selection) {
                                                        return project(selection, context);
                                                    }
                                                });
                                default -> throw new IllegalArgumentException("CELL_KIND");
                            };
                    BigDecimal number =
                            value instanceof Number ? (BigDecimal) typed(value, "decimal") : null;
                    values.put(key, number);
                    output.add(
                            new Cell(
                                    id,
                                    row,
                                    col,
                                    number == null
                                            ? Objects.toString(value, null)
                                            : ReportCalendar.decimal(number)));
                }
            computed.put(id, values);
        }
        return output;
    }
}

package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.GridIndex;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;

/**
 * Compute logical instances in IR order. Coordinate modes affect editing only. At execution,
 * projection matches all common dimension keys.
 */
public final class ReportInstances {
    public record Cell(
            String id,
            List<Object> row,
            List<Object> column,
            String value,
            PaperLayout.Plan child,
            int conditions) {
        public Cell(
                String id,
                List<Object> row,
                List<Object> column,
                String value,
                PaperLayout.Plan child) {
            this(id, row, column, value, child, 0);
        }

        public Cell(String id, List<Object> row, List<Object> column, String value) {
            this(id, row, column, value, null);
        }
    }

    private record Shape(List<String> down, List<String> across) {
        List<String> fields() {
            var out = new ArrayList<>(down);
            out.addAll(across);
            return out;
        }
    }

    private final Map<String, Lookup.Table> spills = new HashMap<>();
    private final SpillGrid spillGrid;
    private final Map<List<Object>, Map<String, BigDecimal>> detail = new HashMap<>();
    private final Map<List<Object>, ReportCalendar.Series> series = new HashMap<>();
    private ReportCalendar.Grid calendar;
    private Map<String, ReportInstances> partitions = Map.of();
    private final Map<String, JsonNode> datasets = new HashMap<>();
    private final Map<String, JsonNode> cells = new LinkedHashMap<>();
    private final Map<String, JsonNode> bands = new LinkedHashMap<>(),
            axes = new LinkedHashMap<>(),
            relations = new HashMap<>();
    private final Map<String, Shape> shapes = new HashMap<>();
    private final Map<String, List<Map<String, Object>>> facts = new HashMap<>();
    private final Map<String, Map<List<Object>, Object>> computed = new HashMap<>();
    private final List<Cell> output = new ArrayList<>();
    RepairEvidence evidence;
    private final DatasetReducer reducer;
    private final String master;
    private final JsonNode bindings;

    private String source(String cell) {
        return bindings.path(cell).asText(master);
    }

    private final List<String> rows;
    private final GridIndex grid;
    private final Map<String, ReportCompiler.Step> templates = new HashMap<>();
    private InstanceLineage lineage;
    private int container;

    private static LocalDate axisStart(LocalDate month, String level) {
        return switch (level) {
            case "quarter" -> month.withMonth(1 + 3 * ((month.getMonthValue() - 1) / 3));
            case "year" -> month.withMonth(1);
            default -> month;
        };
    }

    private void observeParent(String parent, Map<String, Object> context) {
        if (parent.isBlank()) return;
        var dims = shape(parent).fields();
        if (!context.keySet().containsAll(dims)) return;
        var key = DatasetReducer.key(context, dims);
        var content = cells.get(parent).path("content");
        if ("axisMember".equals(content.path("kind").asText())) {
            String field = axes.get(content.path("axis").asText()).path("field").asText();
            int at = dims.indexOf(field);
            if (at >= 0 && key.get(at) instanceof LocalDate month) {
                key = new ArrayList<>(key);
                key.set(at, axisStart(month, content.path("level").asText()));
            }
        }
        lineage.parent(parent, key);
    }

    private Set<String> parents(JsonNode cell) {
        var ids = new LinkedHashSet<String>();
        ids.add(grid.parent(cell, "left"));
        ids.add(grid.parent(cell, "top"));
        int row = rows.indexOf(cell.path("row").asText());
        for (var band : bands.values()) {
            if (row >= rows.indexOf(band.path("firstRow").asText())
                    && row <= rows.indexOf(band.path("lastRow").asText()))
                ids.add(band.path("anchor").asText());
        }
        ids.remove(cell.path("id").asText());
        ids.remove("");
        return ids;
    }
    private final JsonNode policy;
    private final int cap;
    private final Map<String, List<LocalDate>> domains = new HashMap<>();
    private final Map<String, String> orders = new HashMap<>();
    private long work = 4000000;
    private final Map<String, Object> params;

    private final AnalysisOrder ordering;
    private Set<List<Object>> ranked;

    ReportInstances(ReportCompiler.Plan plan, DatasetReducer reducer, Map<String, Object> params) {
        this.reducer = reducer;
        this.params = params;
        var root = plan.steps().getLast().spec();
        ordering = AnalysisOrder.from(root);
        bindings = root.at("/layout/cellSources");
        master = root.at("/layout/dataset").asText();
        policy = root.path("policy");
        rows = names(root.at("/layout/rows"), "id");
        cap =
                Math.min(
                        Math.min(120000, root.at("/execution/maxStored").asInt(120000)),
                        (int) Math.min(120000L, root.at("/execution/maxLogical").asLong(120000)));
        for (var step : plan.steps()) {
            var n = step.spec();
            var id = n.path("id").asText();
            switch (step.op()) {
                case READ -> datasets.put(id, n);
                case CELL, WINDOW, CHILD -> {
                    cells.put(id, n);
                    templates.put(id, step);
                }
                case BAND -> bands.put(id, n);
                case AXIS -> axes.put(id, n);
                case GROUP -> relations.put(id, n);
                default -> {}
            }
        }
        for (var c : cells.values()) {
            var content = c.path("content");
            if ("dimension".equals(content.path("kind").asText())) {
                String field = content.path("field").asText();
                String order = content.path("order").asText("source");
                if (!"source".equals(order)) {
                    String existing =
                            orders.putIfAbsent(source(c.path("id").asText()) + "/" + field, order);
                    check(existing == null || existing.equals(order), "ORDER_CONFLICT");
                }
            }
        }
        for (var axis : axes.values()) {
            if (!"calendar".equals(axis.path("domain").asText())) continue;
            var parameter = params.get(axis.path("period").asText());
            check(parameter instanceof Map, "WINDOW_PERIOD");
            var bounds = (Map<?, ?>) parameter;
            var start = YearMonth.from((LocalDate) bounds.get("start"));
            var end = YearMonth.from((LocalDate) bounds.get("end"));
            List<LocalDate> months = new ArrayList<>();
            for (var m = start; !m.isAfter(end); m = m.plusMonths(1)) {
                check(
                        months.size() < Math.min(4096, root.at("/execution/maxWindow").asInt(4096)),
                        "WINDOW_LIMIT");
                months.add(m.atDay(1));
            }
            if ("desc".equals(axis.path("direction").asText())) Collections.reverse(months);
            domains.put(axis.path("field").asText(), months);
        }
        grid = new GridIndex(root.path("layout"), cells.values());
        spillGrid = new SpillGrid(root.path("layout"), cells.values(), grid);
    }

    private final Map<String, SemanticLevels> exact = new HashMap<>();

    SemanticLevels levels(String dataset, List<String> grain) {
        var fields = new LinkedHashSet<List<String>>();
        for (var entry : cells.entrySet()) {
            var id = entry.getKey();
            if (!dataset.equals(source(id))
                    || !"measure".equals(entry.getValue().at("/content/kind").asText())) continue;
            var keys = shape(id).fields();
            if (!keys.equals(reducer.subtotalKeys(dataset))) fields.add(keys);
        }
        var levels = new SemanticLevels(fields, grain);
        exact.put(dataset, levels);
        return levels;
    }

    void add(String dataset, Map<String, Object> row) {
        if (master.equals(dataset) && !domains.isEmpty()) {
            row = new HashMap<>(row);
            for (String field : domains.keySet())
                if (row.get(field) instanceof LocalDate day) row.put(field, day.withDayOfMonth(1));
        }
        if (!cells.isEmpty()) facts.computeIfAbsent(dataset, x -> new ArrayList<>()).add(row);
    }

    private void spend(long n) {
        work -= n;
        check(work >= 0, "INSTANCE_WORK_LIMIT");
    }

    private List<String> inherited(JsonNode c, String side) {
        boolean down = side.equals("left");
        String id = grid.parent(c, side);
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
        // Each ranked row is a whole tuple. Repeat parent labels when siblings are interleaved.
        if (!ordering.axes().isEmpty() && !down.isEmpty() && across.isEmpty()
                && ordering.axes().containsAll(down)) down.addAll(ordering.axes());
        var shape = new Shape(List.copyOf(down), List.copyOf(across));
        shapes.put(id, shape);
        visiting.remove(id);
        return shape;
    }

    private Set<List<Object>> domain(
            String source, List<Map<String, Object>> data, List<String> fields) {
        if (fields.isEmpty()) return Set.of(List.of());
        if (fields.equals(ordering.axes()) && master.equals(source)) {
            if (ranked == null) {
                var values = summarize(master, new Shape(fields, List.of()));
                var keys = new LinkedHashSet<List<Object>>();
                for (var row : data) keys.add(DatasetReducer.key(row, fields));
                ranked = new LinkedHashSet<>(ordering.select(keys, values));
            }
            return ranked;
        }
        spend(data.size());
        var out = new LinkedHashSet<List<Object>>();
        for (var row : data) out.add(DatasetReducer.key(row, fields));
        if (fields.stream().noneMatch(f -> orders.containsKey(source + "/" + f))) return out;
        // Sort siblings within each parent, preserving source order at other levels.
        List<Map<List<Object>, Integer>> positions = new ArrayList<>();
        for (int i = 1; i <= fields.size(); i++) {
            var index = new HashMap<List<Object>, Integer>();
            for (var tuple : out) index.putIfAbsent(tuple.subList(0, i), index.size());
            positions.add(index);
        }
        var sorted = new ArrayList<>(out);
        sorted.sort(
                (a, b) -> {
                    for (int i = 0; i < fields.size(); i++) {
                        if (a.get(i).equals(b.get(i))) continue;
                        String order = orders.get(source + "/" + fields.get(i));
                        if (order == null)
                            return Integer.compare(
                                    positions.get(i).get(a.subList(0, i + 1)),
                                    positions.get(i).get(b.subList(0, i + 1)));
                        int cmp = compare(a.get(i), b.get(i));
                        if (cmp != 0) return "desc".equals(order) ? -cmp : cmp;
                    }
                    return 0;
                });
        return new LinkedHashSet<>(sorted);
    }

    @SuppressWarnings("unchecked")
    private static int compare(Object a, Object b) {
        return ((Comparable<Object>) a).compareTo(b);
    }

    private final Map<String, Map<List<Object>, Map<String, BigDecimal>>> subtotals =
            new HashMap<>();

    private Map<List<Object>, Map<String, BigDecimal>> summarize(String master, Shape shape) {
        var fields = shape.fields();
        return subtotals.computeIfAbsent(
                master + "/" + String.join("/", fields),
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
                    var levels = exact.get(master);
                    var projection =
                            levels == null ? null : levels.resolve(fields, grouped.keySet());
                    grouped.forEach(
                            (key, b) -> {
                                var amounts =
                                        projection == null
                                                ? reducer.level(master, fields, key, b)
                                                : new LinkedHashMap<>(projection.get(key));
                                reducer.calculateCell(master, fields, key, amounts);
                                result.put(key, amounts);
                            });
                    if (evidence != null) evidence.groups(master, fields, data, result);
                    return result;
                });
    }

    private Lookup.Table observed(Lookup.Table table, String name) {
        if (lineage == null) return table;
        String shape = name + "/" + table.rows() + "/" + table.columns();
        lineage.range("matrix/" + shape);
        return new Lookup.Table(table.rows(), table.columns(), table.values(), i -> {
            if (i < 0) lineage.range("miss/" + shape);
            else lineage.range("hit/" + shape + "/" + (1 + i / table.columns()) + "/"
                    + (1 + i % table.columns()) + "/" + (table.values().get(i) == null ? "null" : "value"));
        });
    }

    private Lookup.Table project(
            JsonNode ref, Map<String, Object> context, String owner, boolean matrix) {
        String target =
                ref.has("start") ? ref.at("/start/cell").asText() : ref.path("cell").asText();
        var remote = partitions.get(target);
        if (remote != null && remote != this)
            return remote.project(
                    ref, source(owner).equals(remote.master) ? context : Map.of(), target, matrix);
        if (ref.path("spill").asBoolean()) {
            var table = spills.get(target);
            check(table != null, "SPILL_REF");
            spend(table.values().size());
            if (lineage != null) lineage.read(target, List.of());
            return matrix ? observed(table, InstanceLineage.address(grid, target) + "#") : table;
        }
        if (!"range".equals(ref.path("kind").asText())) {
            String id = ref.path("cell").asText();
            var values = projectId(id, source(id).equals(source(owner)) ? context : Map.of());
            var table = new Lookup.Table(values.size(), 1, values);
            return matrix ? observed(table, InstanceLineage.address(grid, id)) : table;
        }
        var ids = grid.range(ref, "/layout/cells");
        if (!matrix) {
            var out = new ArrayList<Object>();
            for (String id : ids)
                out.addAll(projectId(id, source(id).equals(source(owner)) ? context : Map.of()));
            return new Lookup.Table(out.size(), 1, out);
        }
        // A rectangular reference selects whole expanded tracks, not a scalar projection.
        String a = ref.at("/start/cell").asText(), b = ref.at("/end/cell").asText();
        int y = Math.min(grid.row(a), grid.row(b)), x = Math.min(grid.column(a), grid.column(b));
        int h = Math.abs(grid.row(a) - grid.row(b)) + 1,
                w = Math.abs(grid.column(a) - grid.column(b)) + 1;
        spend((long) h * w);
        check((long) h * w <= 250000, "ARRAY_LIMIT");
        var heights = new int[h];
        var widths = new int[w];
        Arrays.fill(heights, 1);
        Arrays.fill(widths, 1);
        var tiles = new ArrayList<List<Object>>();
        for (String id : ids) {
            var values = projectId(id, Map.of());
            tiles.add(values);
            if (values.size() <= 1) continue;
            var shape = shape(id);
            check(shape.across.isEmpty() || shape.down.isEmpty(), "ARRAY_SHAPE");
            int r = grid.row(id) - y, c = grid.column(id) - x;
            if (shape.across.isEmpty()) heights[r] = Math.max(heights[r], values.size());
            else widths[c] = Math.max(widths[c], values.size());
        }
        int rows = Arrays.stream(heights).sum(), cols = Arrays.stream(widths).sum();
        check((long) rows * cols <= 250000, "ARRAY_LIMIT");
        spend((long) rows * cols);
        var flat = new ArrayList<Object>(Collections.nCopies(rows * cols, null));
        Arrays.parallelPrefix(heights, Integer::sum);
        Arrays.parallelPrefix(widths, Integer::sum);
        for (int i = 0; i < ids.size(); i++) {
            var id = ids.get(i);
            int r = grid.row(id) - y, c = grid.column(id) - x;
            int offset = (r == 0 ? 0 : heights[r - 1]) * cols + (c == 0 ? 0 : widths[c - 1]);
            var tile = tiles.get(i);
            int stride = shape(id).across.isEmpty() ? cols : 1;
            for (int j = 0; j < tile.size(); j++) flat.set(offset + j * stride, tile.get(j));
        }
        return observed(new Lookup.Table(rows, cols, flat),
                InstanceLineage.address(grid, a) + ":" + InstanceLineage.address(grid, b));
    }

    private List<Object> projectId(String id, Map<String, Object> context) {
        check(computed.containsKey(id), "UNBOUND_REFERENCE");
        var target = computed.get(id);
        var dims = shape(id).fields();
        if (context.keySet().containsAll(dims)) {
            spend(1);
            var key = DatasetReducer.key(context, dims);
            if (lineage != null && target.containsKey(key)) lineage.read(id, key);
            return Collections.singletonList(target.get(key));
        }
        spend(target.size());
        var out = new ArrayList<Object>();
        outer:
        for (var entry : target.entrySet()) {
            for (int i = 0; i < dims.size(); i++) {
                String field = dims.get(i);
                if (context.containsKey(field) && !context.get(field).equals(entry.getKey().get(i)))
                    continue outer;
            }
            if (lineage != null) lineage.read(id, entry.getKey());
            out.add(entry.getValue());
        }
        return out;
    }

    List<Cell> finish(DatasetReducer.Result result, ReportCalendar.Grid calendar) {
        return finish(result, calendar, null, null);
    }

    List<Cell> finish(
            DatasetReducer.Result result,
            ReportCalendar.Grid calendar,
            FormulaRun run,
            ChildTable children) {
        return finish(result, calendar, run, children, 0, new ChildTable.Budget());
    }

    List<Cell> finish(
            DatasetReducer.Result result,
            ReportCalendar.Grid calendar,
            FormulaRun run,
            ChildTable children,
            int depth,
            ChildTable.Budget budget) {
        prepare(result, calendar, Map.of());
        for (var id : cells.keySet()) compute(id, run, children, depth, budget);
        return complete();
    }

    void prepare(
            DatasetReducer.Result result,
            ReportCalendar.Grid grid,
            Map<String, ReportInstances> partitions) {
        this.partitions = partitions;
        this.calendar = grid;
        result.groups().forEach(g -> detail.put(g.key(), g.values()));
        grid.rows().forEach(s -> series.put(s.key(), s));
    }

    List<Cell> complete() {
        evaluateConditions();
        return output;
    }

    int count() {
        return output.size();
    }

    void compute(
            String id, FormulaRun run, ChildTable children, int depth, ChildTable.Budget budget) {
        lineage = budget.lineage;
        container = budget.container;
        var cell = cells.get(id);
        var n = cell.path("content");
        var kind = n.path("kind").asText();
        ChildTable.Projection child = null;
        if ("subreport".equals(kind)) {
            if (children == null) return;
            var rel = relations.get(n.path("relation").asText());
            String source = rel.path("dataset").asText();
            var lines = facts.getOrDefault(source, List.of());
            spend(lines.size());
            child = children.bind(n, rel, datasets.get(source), lines, params);
        }
        var shape = shape(id);
        var fields = shape.fields();
        String binding = source(id);
        var data = facts.getOrDefault(binding, List.of());
        Map<List<Object>, Map<String, Object>> lines = new HashMap<>();
        if (binding.equals(master)
                && !reducer.subtotalKeys(master).containsAll(shape.down)
                && !bands.isEmpty()) {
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
        var down = domain(binding, data, shape.down);
        var across = domain(binding, data, shape.across);
        if (binding.equals(master)
                && shape.across.size() == 1
                && domains.containsKey(shape.across.getFirst())) {
            across = new LinkedHashSet<>();
            for (var month : domains.get(shape.across.getFirst())) {
                across.add(List.of(axisStart(month, n.path("level").asText())));
            }
        }
        check((long) down.size() * across.size() + output.size() <= cap, "INSTANCE_LIMIT");
        var expression = n.has("expr") ? new ReportFormula(n.path("expr"), policy) : null;
        String signature =
                expression == null || run == null
                        ? null
                        : FormulaRun.signature(n.path("expr"), policy, fields);
        Map<List<Object>, Object> values = new LinkedHashMap<>();
        var parents = lineage == null ? Set.<String>of() : parents(cell);
        int ordinal = 0;
        for (var row : down)
            for (var col : across) {
                var key = new ArrayList<Object>(row);
                key.addAll(col);
                var context = new LinkedHashMap<String, Object>();
                for (int i = 0; i < fields.size(); i++) context.put(fields.get(i), key.get(i));
                int instance = -1;
                if (lineage != null) {
                    instance = lineage.begin(container, id, key, ordinal / across.size() + 1,
                            ordinal % across.size() + 1);
                    if (container >= 0) lineage.childTemplate(grid, templates.get(id));
                    ordinal++;
                    for (var parent : parents) observeParent(parent, context);
                }
                if (child != null && child.plan() != null) {
                    budget.container = instance;
                    var plan = children.nested(child, context, depth, budget);
                    budget.container = container;
                    var raw = new StringJoiner("\n");
                    for (var section : plan.pages()) for (var line : section.lines()) {
                        var parts = new StringJoiner(" · ");
                        for (var box : line.boxes()) parts.add(Objects.toString(box.raw(), ""));
                        raw.add(parts.toString());
                        check(raw.length() <= 32767, "CHILD_TEXT_LIMIT");
                    }
                    check(raw.length() <= 32767, "CHILD_TEXT_LIMIT");
                    output.add(new Cell(id, row, col, raw.toString(), plan));
                    values.put(key, null);
                    continue;
                }
                Object value =
                        switch (kind) {
                            case "subreport" -> child.render(context);
                            case "text" -> n.path("text").asText();
                            case "parameter" -> params.get(n.path("param").asText());
                            case "number" -> new BigDecimal(n.path("value").asText());
                            case "dimension", "bandMember" -> context.get(n.path("field").asText());
                            case "axisMember" -> col.getLast();
                            case "detailField" -> lines.get(row).get(n.path("field").asText());
                            case "detailAggregate" ->
                                    detail.get(row).get(n.path("measure").asText());
                            case "measure" ->
                                    summarize(binding, shape)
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
                                if (lineage != null) {
                                    var months = calendar.months();
                                    lineage.range(ReportCalendar.scope(n.path("operation"), months,
                                            col.isEmpty() ? months.size() - 1 : i, list.get(i) == null));
                                }
                                yield typed(list.get(i), "decimal");
                            }
                            case "formula" ->
                                    run != null
                                            ? run.evaluateValue(
                                                    id,
                                                    row,
                                                    col,
                                                    signature,
                                                    expression,
                                                    selection ->
                                                            project(
                                                                    selection,
                                                                    context,
                                                                    id,
                                                                    expression.matrix(selection)))
                                            : expression.cellValue(
                                                    new ReportFormula.Scope() {
                                                        public BigDecimal measure(String metric) {
                                                            return null;
                                                        }

                                                        public List<BigDecimal> resolve(
                                                                JsonNode selection) {
                                                            return table(selection).numbers();
                                                        }

                                                        public List<?> directValues(
                                                                JsonNode selection) {
                                                            return table(selection).values();
                                                        }

                                                        public Lookup.Table table(
                                                                JsonNode selection) {
                                                            return project(
                                                                    selection,
                                                                    context,
                                                                    id,
                                                                    expression.matrix(selection));
                                                        }
                                                    });
                            default -> throw new IllegalArgumentException("CELL_KIND");
                        };
                if (value instanceof Lookup.Table table) {
                    check(fields.isEmpty(), "SPILL_CONTEXT");
                    check(output.size() + (long) table.values().size() <= cap, "INSTANCE_LIMIT");
                    spillGrid.place(id, table, output);
                    spills.put(id, table);
                    value = table.values().getFirst();
                }
                BigDecimal number =
                        value instanceof Number ? (BigDecimal) typed(value, "decimal") : null;
                values.put(key, number == null ? value : number);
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

    // Formatting is evaluated after all values, so a predicate may read itself or a later cell.
    private void evaluateConditions() {
        var predicates = new HashMap<String, Map<Integer, ReportFormula>>();
        for (var entry : cells.entrySet()) {
            int i = 0;
            for (var rule : entry.getValue().path("rules")) {
                if (rule.has("expr") && !rule.path("disabled").asBoolean())
                    predicates
                            .computeIfAbsent(entry.getKey(), k -> new HashMap<>())
                            .put(i, new ReportFormula(rule.path("expr"), policy, true));
                i++;
            }
        }
        if (predicates.isEmpty()) return;
        for (int i = 0; i < output.size(); i++) {
            var v = output.get(i);
            var tests = predicates.get(v.id());
            if (tests == null) continue;
            var key = new ArrayList<Object>(v.row());
            key.addAll(v.column());
            if (lineage != null) lineage.condition(container, v.id(), key);
            var fields = shape(v.id()).fields();
            var context = new HashMap<String, Object>();
            for (int j = 0; j < fields.size(); j++) context.put(fields.get(j), key.get(j));
            var scope =
                    new ReportFormula.Scope() {
                        public BigDecimal measure(String metric) {
                            return null;
                        }

                        public List<BigDecimal> resolve(JsonNode selection) {
                            return project(selection, context, v.id(), false).numbers();
                        }

                        public Lookup.Table table(JsonNode selection) {
                            return project(selection, context, v.id(), true);
                        }
                    };
            int mask = 0;
            var rules = cells.get(v.id()).path("rules");
            for (int j = 0; j < rules.size(); j++) {
                var rule = rules.get(j);
                if (rule.path("disabled").asBoolean()) continue;
                if (tests.containsKey(j) && tests.get(j).test(scope)) mask |= 1 << j;
                if (rule.path("stop").asBoolean()
                        && com.auraboot.framework.bi.report.layout.ConditionalFormat.matches(
                                rule, v.value(), mask, j)) break;
            }
            output.set(i, new Cell(v.id(), v.row(), v.column(), v.value(), v.child(), mask));
        }
    }
}

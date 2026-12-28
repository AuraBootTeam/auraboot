package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;
import com.auraboot.framework.agent.provider.RelatedSetQuery.Route;
import com.auraboot.framework.meta.dto.AggregateQueryRequest.FilterConfig;
import com.auraboot.framework.meta.service.AggregateQueryService;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;

/** One request, inside the list reader's repeatable-read transaction. A child has exactly
 * one parent along each admitted path. Never join independent facts to one another. */
final class RelatedAggregation {
    private static final Map<String, String> OPS = Map.of(
            "count", "数量", "sum", "合计", "avg", "平均", "min", "最小", "max", "最大");
    private final RelatedSetQuery lists;
    private final AggregateQueryService queries;
    private final Long tenant;
    private final Node root;
    private final List<Map<String, Object>> roots;
    private final Map<List<?>, Route> routes = new HashMap<>();
    private final Instant now = Instant.now();
    private String currency;
    private String sourceCurrency;
    List<?> allRows;
    final Set<String> dependencies = new HashSet<>();

    RelatedAggregation(RelatedSetQuery lists, AggregateQueryService queries, Long tenant, Node root,
                       List<Map<String, Object>> roots) {
        this.lists = lists;
        this.queries = queries;
        this.tenant = tenant;
        this.root = root;
        this.roots = roots;
    }

    record Measure(List<?> path, Route route, String op, String field, String unitField,
                   List<FilterConfig> filters, String caption) {}
    record Group(String title, List<Cell> cells) {}

    // Keep the exact numerator and denominator through HAVING and ranking.
    record Cell(BigDecimal value, BigDecimal denominator) implements Comparable<Cell> {
        Cell(BigDecimal value, long denominator) {
            this(value, BigDecimal.valueOf(denominator));
        }
        Cell {
            if (denominator.signum() == 0) {
                throw unavailable();
            }
            if (denominator.signum() < 0) {
                denominator = denominator.negate();
                value = value.negate();
            }
        }
        @Override public int compareTo(Cell other) {
            return value.multiply(other.denominator)
                    .compareTo(other.value.multiply(denominator));
        }
        String display() {
            return (BigDecimal.ONE.equals(denominator) ? value : value.divide(denominator, 8, RoundingMode.HALF_UP))
                    .stripTrailingZeros().toPlainString();
        }
    }

    static final class Total {
        long count;
        BigDecimal value;
        void add(String op, long rows, BigDecimal part) {
            if (rows <= 0 || part == null) {
                throw unavailable();
            }
            count = Math.addExact(count, rows);
            value = value == null ? part : switch (op) {
                case "min" -> value.min(part);
                case "max" -> value.max(part);
                default -> value.add(part);
            };
        }
        Cell finish(String op) {
            if ("count".equals(op)) {
                return new Cell(BigDecimal.valueOf(count), 1);
            }
            if (count == 0) {
                return null;
            }
            return new Cell(value, "avg".equals(op) ? count : 1);
        }
    }

    Map<String, Object> execute(Map<?, ?> plan, Map<?, ?> scope) {
        if (!Set.of("groupBy", "metrics", "formulas", "currency", "rateDate", "sourceCurrency", "targetUnit", "missing", "having", "orderBy", "limit").containsAll(plan.keySet())
                || !(plan.get("groupBy") instanceof String by) || !(plan.get("metrics") instanceof List<?> raw)
                || raw.isEmpty() || raw.size() > 8) {
            throw unavailable();
        }
        if (plan.containsKey("sourceCurrency")) {
            if (plan.containsKey("currency")) throw unavailable();
            sourceCurrency = currencyCode(title(plan.get("sourceCurrency")));
        }
        var measures = raw.stream().map(this::resolve).toList();
        measures.forEach(m -> m.route().nodes().forEach(n -> dependencies.add(n.model())));
        var formulas = MetricFormula.parse(plan, measures);
        String targetUnit = plan.containsKey("targetUnit") ? title(plan.get("targetUnit")) : null;
        var units = new ArrayList<MetricUnits>();
        if (targetUnit != null) {
            if (plan.containsKey("currency") || !formulas.isEmpty() || plan.containsKey("missing")) throw unavailable();
            for (var m : measures) {
                if (m.unitField()!=null || "count".equals(m.op())) throw unavailable();
                var leaf=m.route().nodes().getLast();
                var declared=MetricUnits.from(leaf.fields().get(m.field()).label());
                declared.convert(null,targetUnit);
                units.add(declared);
            }
        }
        var titles = new LinkedHashMap<String, String>();
        var groups = new LinkedHashMap<String, String>();
        boolean each = "each".equals(by) || root.label().equals(by);
        boolean all = "all".equals(by);
        String field = each || all ? null : groupField(root, by);
        if (each && (root.title() == null || !root.visible().contains(root.title()))) {
            throw unavailable();
        }
        if (all) {
            titles.put("all", "合计");
        }
        for (var row : roots) {
            String pid = (String) row.get("pid");
            String title = each ? title(row.get(root.title())) : all ? "合计" : dimension(root, field, row);
            String key = each ? pid : all ? "all" : title;
            titles.put(key, title);
            groups.put(pid, key);
        }
        if (new HashSet<>(titles.values()).size() != titles.size()) {
            throw unavailable();
        }
        var reader = new AggregateBranchReader(lists, queries, groups);
        reader.configureCurrency(plan, measures);
        var columns = reader.calculate(measures);
        boolean split = "split".equals(plan.get("currency"));
        if (split) {
            titles.clear();
            columns.forEach(column -> column.keySet().forEach(key -> titles.put(key, key)));
        }
        currency = reader.currency();
        var rows = new ArrayList<Group>();
        for (var entry : titles.entrySet()) {
            var cells = new ArrayList<Cell>();
            for (int i = 0; i < columns.size(); i++) {
                var value = columns.get(i).getOrDefault(entry.getKey(), new Total()).finish(measures.get(i).op());
                cells.add(targetUnit == null ? value : units.get(i).convert(value, targetUnit));
            }
            formulas.forEach(formula -> cells.add(formula.evaluate(cells)));
            rows.add(new Group(entry.getValue(), cells));
        }
        String dimension = each ? root.label() : all ? "全部" : root.fields().get(field).label();
        var answer = result(rows, split ? "币种" : dimension, measures, formulas, plan, scope);
        var diagnosis = MetricDiagnosis.explain(rows, measures, formulas, plan);
        if (!diagnosis.isEmpty()) answer.put("diagnosis", diagnosis);
        answer.put("conditions", answer.get("conditions") + reader.evidence());
        return answer;
    }

    static String title(Object raw) {
        if (!(raw instanceof String text) || text.isBlank() || text.length() > 200) {
            throw unavailable();
        }
        return text;
    }

    static String dimension(Node node, String code, Map<String, Object> row) {
        var info = node.fields().get(code);
        String raw = title(row.get(code));
        return info.choices().isEmpty() ? raw : title(info.choices().get(raw));
    }

    // Only strip a published object prefix when the visible field is unambiguous.
    static String groupField(Node node, String label) {
        var matches = SetCriterion.definitions(node).keySet().stream()
                .filter(name -> label.equals(name) || label.equals(node.label() + name)).toList();
        if (matches.size() != 1) {
            throw unavailable();
        }
        return field(node, matches.getFirst());
    }

    private static String field(Node node, String label) {
        if (!SetCriterion.definitions(node).containsKey(label)) {
            throw unavailable();
        }
        var matches = node.fields().entrySet().stream().filter(e -> node.visible().contains(e.getKey())
                && label.equals(e.getValue().label()) && e.getValue().target() == null).toList();
        if (matches.size() != 1) {
            throw unavailable();
        }
        return matches.getFirst().getKey();
    }

    private Measure resolve(Object raw) {
        // Some providers add a metric alias. Never forward it as SQL or render it as evidence.
        if (!(raw instanceof Map<?, ?> spec)
                || !Set.of("op", "field", "path", "filters", "period", "alias").containsAll(spec.keySet())
                || spec.containsKey("alias") && (!(spec.get("alias") instanceof String alias) || alias.length() > 64)
                || !(spec.get("op") instanceof String op) || !OPS.containsKey(op)
                || !(spec.get("path") instanceof List<?> path) || path.size() > 3) {
                    throw unavailable();
                }
        var route = routes.computeIfAbsent(List.copyOf(path), key -> lists.route(tenant, root, key));
        if (route.timeline() != null || route.edges().stream().anyMatch(edge -> !edge.reverse())) {
            throw unavailable();
        }
        Node leaf = route.nodes().getLast();
        String name = spec.get("field") instanceof String label ? label : "";
        String code = "pid";
        String unit = null;
        if ("count".equals(op)) {
            if (!name.isBlank() || (spec.get("field") != null && !(spec.get("field") instanceof String))) {
                throw unavailable();
            }
        } else {
            code = field(leaf, title(name));
            String type = leaf.fields().get(code).dataType();
            if (!Set.of("decimal", "number", "integer", "int", "money", "currency").contains(type)
                    || !leaf.fields().get(code).choices().isEmpty()) {
                        throw unavailable();
                    }
            if (Set.of("money", "currency").contains(type)) {
                var units = leaf.fields().keySet().stream().filter(leaf.visible()::contains)
                        .filter(key -> key.endsWith("_currency_code") && !key.endsWith("_base_currency_code")).toList();
                if (units.size() != 1) {
                    throw unavailable();
                }
                unit = units.getFirst();
            }
        }
        List<FilterConfig> filters = new ArrayList<>();
        String caption = (path.isEmpty() ? root.label() : String.join(" → ", path.stream().map(String::valueOf).toList()))
                + " · " + name + OPS.get(op);
        if (sourceCurrency != null) {
            if (unit == null) throw unavailable();
            filters.add(filter(unit, "eq", sourceCurrency));
            caption += "，" + leaf.fields().get(unit).label() + " = " + sourceCurrency;
        }
        if (spec.containsKey("period")) {
            var period = MetricPeriod.resolve(spec.get("period"), now);
            var date = field(leaf, period.field());
            var type = leaf.fields().get(date).dataType();
            filters.add(filter(date, "ge", period.bound(period.start(), type)));
            filters.add(filter(date, "lt", period.bound(period.end(), type)));
            caption += "，" + period.caption();
        }
        if (spec.containsKey("filters")) {
            if (!(spec.get("filters") instanceof List<?> items) || items.size() > 6) {
                throw unavailable();
            }
            for (var item : items) {
                // The currency was independently bound to the published currency field from the user's text.
                if (sourceCurrency != null && item instanceof Map<?, ?> f && f.size() == 4
                        && Integer.valueOf(path.size()).equals(f.get("level")) && name.equals(f.get("field"))
                        && "eq".equals(f.get("op")) && sourceCurrency.equals(f.get("value"))) continue;
                var test = SetCriterion.parse(route.nodes(), item, now);
                if (test.level() != path.size()) {
                    throw unavailable();
                }
                var condition = (Map<?, ?>) item;
                if (sourceCurrency != null && unit.equals(field(leaf, (String) condition.get("field")))) {
                    if (!"eq".equals(condition.get("op"))
                            || !sourceCurrency.equals(currencyCode(title(condition.get("value"))))) throw unavailable();
                    continue;
                }
                filters.add(predicate(leaf, condition));
                caption += "，" + test.caption();
            }
        }
        return new Measure(path, route, op, code, unit, filters, caption);
    }

    private static FilterConfig predicate(Node node, Map<?, ?> item) {
        String code = field(node, (String) item.get("field"));
        String op = (String) item.get("op");
        if ("days".equals(op)) {
            throw unavailable();
        }
        var info = node.fields().get(code);
        String value = (String) item.get("value");
        var inputs = "in".equals(op) ? Arrays.asList(value.split("[,，]")) : List.of(value);
        List<Object> values = new ArrayList<>();
        for (String part : inputs) {
            String label = part.strip();
            if (!info.choices().isEmpty()) {
                values.add(info.choices().entrySet().stream().filter(e -> label.equals(e.getValue()))
                        .findFirst().orElseThrow(RelatedRecordQuery::unavailable).getKey());
            } else if (code.endsWith("_currency_code") && "string".equals(info.dataType())) {
                values.add(currencyCode(label));
            } else if (Set.of("decimal", "integer", "money", "number", "int", "currency").contains(info.dataType())) {
                values.add(new BigDecimal(label));
            } else if ("string".equals(info.dataType())) values.add(label);
            else throw unavailable();
        }
        return filter(code, op, "in".equals(op) ? values : values.getFirst());
    }

    static String currencyCode(String label) {
        if (label.matches("[A-Z]{3}")) {
            return java.util.Currency.getInstance(label).getCurrencyCode();
        }
        var names = java.util.Currency.getAvailableCurrencies().stream()
                .filter(c -> c.getDisplayName(java.util.Locale.SIMPLIFIED_CHINESE).equals(label)
                        || c.getDisplayName(java.util.Locale.ENGLISH).equalsIgnoreCase(label))
                .map(java.util.Currency::getCurrencyCode).toList();
        if (names.size() != 1) {
            throw unavailable();
        }
        return names.getFirst();
    }

    static FilterConfig filter(String key, String op, Object value) {
        var filter = new FilterConfig();
        filter.setField(key);
        filter.setOperator(op);
        filter.setValue(value);
        return filter;
    }

    static BigDecimal number(Object raw) {
        if (!(raw instanceof Number n) || n.toString().length() > 60) {
            throw unavailable();
        }
        var value = new BigDecimal(n.toString());
        if (value.scale() < -30 || value.scale() > 40) {
            throw unavailable();
        }
        return value;
    }

    private static int index(Map<?, ?> spec, int size) {
        int i = number(spec.get("metric")).intValueExact();
        if (i < 1 || i > size) {
            throw unavailable();
        }
        return i - 1;
    }

    static boolean keep(Cell cell, String op, Cell limit) {
        if (cell == null) {
            return false;
        }
        int delta = cell.compareTo(limit);
        return switch (op) {
            case "eq" -> delta == 0;
            case "gt" -> delta > 0;
            case "ge" -> delta >= 0;
            case "lt" -> delta < 0;
            case "le" -> delta <= 0;
            default -> throw unavailable();
        };
    }

    private Map<String, Object> result(List<Group> rows, String dimension, List<Measure> measures,
                                       List<MetricFormula> formulas, Map<?, ?> plan, Map<?, ?> scope) {
        var columns = new ArrayList<>(measures.stream().map(m -> m.caption()
                + (m.unitField() != null && currency != null ? "（" + currency + "）" : "")).toList());
        if (plan.containsKey("targetUnit")) columns.replaceAll(label -> label + "，换算为" + plan.get("targetUnit"));
        formulas.forEach(formula -> columns.add(formula.caption()));
        if (new HashSet<>(columns).size() != columns.size()) {
            throw unavailable();
        }
        String conditions = "按" + dimension + "分组，各分支独立汇总。无可见记录时计数为 0，其他指标以 — 表示";
        if (measures.stream().anyMatch(m -> "avg".equals(m.op()))) conditions += "。平均值最多展示八位小数";
        if (!formulas.isEmpty()) {
            conditions += "。各项先独立汇总再计算，除数为零或来源缺失显示 —，结果最多保留八位小数";
        }
        if (plan.containsKey("having")) {
            if (!(plan.get("having") instanceof Map<?, ?> having)
                    || !having.keySet().equals(Set.of("metric", "op", "value"))) {
                        throw unavailable();
                    }
            int i = index(having, columns.size());
            String op = title(having.get("op"));
            var symbol = Map.of("eq", "=", "gt", ">", "ge", "≥", "lt", "<", "le", "≤").get(op);
            if (symbol == null) {
                throw unavailable();
            }
            var limit = new Cell(number(having.get("value")), 1);
            rows.removeIf(r -> !keep(r.cells().get(i), op, limit));
            conditions += "；第" + (i + 1) + "项" + symbol + limit.display();
        }
        Comparator<Group> order = Comparator.comparing(Group::title);
        if (plan.containsKey("orderBy")) {
            if (!(plan.get("orderBy") instanceof Map<?, ?> sort)
                    || !sort.keySet().equals(Set.of("metric", "direction"))
                    || !Set.of("asc", "desc").contains(sort.get("direction"))) {
                        throw unavailable();
                    }
            int i = index(sort, columns.size());
            boolean desc = "desc".equals(sort.get("direction"));
            Comparator<Cell> cmp = desc ? Comparator.reverseOrder() : Comparator.naturalOrder();
            order = Comparator.comparing((Group r) -> r.cells().get(i), Comparator.nullsLast(cmp)).thenComparing(order);
            conditions += "；第" + (i + 1) + "项" + (desc ? "降序" : "升序") + "，同值按组名排序";
        }
        rows.sort(order);
        int limit = plan.containsKey("limit") ? number(plan.get("limit")).intValueExact() : 50;
        if (limit < 1 || limit > 50 || plan.containsKey("limit") && !plan.containsKey("orderBy")) {
            throw unavailable();
        }
        var complete = rows.stream().map(r -> Map.of("group", r.title(),
                "values", r.cells().stream().map(c -> c == null ? "—" : c.display()).toList())).toList();
        var preview = complete.stream().limit(limit).toList();
        allRows = plan.containsKey("limit") ? preview : complete;
        String range = (scope.get("selected") instanceof List<?> ids && !ids.isEmpty() ? "当前选中" : "当前列表范围")
                + " · " + root.label();
        String summary = range + "，核对 " + roots.size() + " 条，符合条件 " + rows.size() + " 组。"
                + (preview.size() < rows.size() ? "仅展示前 " + limit + " 组。" : "")
                + "仅统计当前成员可见记录。";
        var answer = new LinkedHashMap<String, Object>();
        answer.put("outcome", "aggregate_result");
        answer.put("scope", range);
        answer.put("dimension", dimension);
        answer.put("columns", columns);
        answer.put("conditions", conditions);
        answer.put("asOf", now.toString());
        answer.put("scanned", roots.size());
        answer.put("count", rows.size());
        answer.put("rows", preview);
        answer.put("partial", rows.size() > preview.size());
        if (plan.get("missing") instanceof List<?> missing && !missing.isEmpty()) {
            var names = missing.stream().map(RelatedAggregation::title).toList();
            answer.put("unavailable", names);
            summary += "仅完成部分指标。" + String.join("、", names) + "缺少可核实的计算依据，无法计算，不能视为零。";
        }
        answer.put("summary", summary);
        return answer;
    }
}

package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.AnalysisActionCatalog.unique;
import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;
import static com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;

/** Resolve labels against the authorized graph again inside the read transaction. */
final class ProjectionPlan {
    static final Set<String> NUMBERS = Set.of("decimal", "number", "integer", "int");
    static final Set<String> UNITS = Set.of("string", "text", "varchar");
    private final RelatedSetQuery sets;
    private final Node root;
    private final Map<?, ?> spec;

    ProjectionPlan(RelatedSetQuery sets, Node root, Map<?, ?> spec) {
        this.sets = sets;
        this.root = root;
        this.spec = spec;
    }

    private static String label(Object v) {
        if (!(v instanceof String s) || s.isBlank() || s.length() > 120) {
            throw unavailable();
        }
        return s;
    }

    private static String field(Node node, Object name, Set<String> types) {
        String code = unique(node, label(name));
        if (code == null
                || !SetCriterion.definitions(node).containsKey(name)
                || !types.contains(node.fields().get(code).dataType())) {
            throw unavailable();
        }
        return code;
    }

    private static String title(Node node) {
        if (node.title() == null || !node.visible().contains(node.title())) {
            throw unavailable();
        }
        return node.title();
    }

    private void collect(boolean incoming, Map<String, List<BalanceProjection.Flow>> events) {
        if (!(spec.get(incoming ? "incoming" : "outgoing") instanceof Map<?, ?> flow)
                || !flow.keySet()
                        .equals(Set.of("path", "date", "quantity", "unit", "state", "active"))) {
            throw unavailable();
        }
        var path = sets.route(getCurrentTenantId(), root, List.of(label(flow.get("path"))));
        if (path.edges().size() != 1 || !path.edges().getFirst().reverse()) {
            throw unavailable();
        }
        var node = path.nodes().getLast();
        var join = path.edges().getFirst().field();
        var date = field(node, flow.get("date"), Set.of("date"));
        var quantity = field(node, flow.get("quantity"), NUMBERS);
        var unit = field(node, flow.get("unit"), UNITS);
        var state = label(flow.get("state"));
        var active = label(flow.get("active"));
        if (!(SetCriterion.definitions(node).get(state) instanceof Collection<?> choices)
                || Collections.frequency(choices, active) != 1) {
            throw unavailable();
        }
        var include =
                SetCriterion.parse(
                        List.of(node),
                        Map.of("level", 0, "field", state, "op", "eq", "value", active),
                        Instant.now());
        var name = title(node);
        for (var row : sets.readLinked(node.model(), join, events.keySet(), 500)) {
            if (!include.test(row)) {
                continue;
            }
            events.get(row.get(join))
                    .add(
                            new BalanceProjection.Flow(
                                    DeadlinePlan.date(row.get(date)),
                                    DeadlinePlan.number(row.get(quantity)),
                                    label(row.get(unit)),
                                    incoming,
                                    label(row.get(name))));
        }
    }

    private static String fmt(BigDecimal n) {
        return n.stripTrailingZeros().toPlainString();
    }

    Map<String, Object> execute(List<Map<String, Object>> rows, int days, Instant now) {
        if (!spec.keySet().equals(Set.of("opening", "safety", "unit", "incoming", "outgoing"))
                || rows.size() > 100
                || !(spec.get("incoming") instanceof Map<?, ?> in)
                || !(spec.get("outgoing") instanceof Map<?, ?> out)
                || Objects.equals(in.get("path"), out.get("path"))) {
            throw unavailable();
        }
        var opening = field(root, spec.get("opening"), NUMBERS);
        var safety = field(root, spec.get("safety"), NUMBERS);
        if (opening.equals(safety)) {
            throw unavailable();
        }
        var unit = field(root, spec.get("unit"), UNITS);
        var subject = title(root);
        var events = new LinkedHashMap<String, List<BalanceProjection.Flow>>();
        for (var row : rows) {
            if (events.put(label(row.get("pid")), new ArrayList<>()) != null) {
                throw unavailable();
            }
        }
        collect(true, events);
        collect(false, events);
        var start = now.atZone(ZoneId.of("Asia/Shanghai")).toLocalDate();
        var output = new ArrayList<Map<String, Object>>();
        var names = new HashSet<String>();
        var shortfalls = new TreeMap<LocalDate, List<String>>();
        for (var row : rows) {
            var name = label(row.get(subject));
            if (!names.add(name)) {
                return MetricDiscovery.notice("当前范围有同名记录，请缩小范围后再核对。");
            }
            var u = label(row.get(unit));
            var initial = DeadlinePlan.number(row.get(opening));
            var floor = DeadlinePlan.number(row.get(safety));
            var series =
                    BalanceProjection.calculate(
                            start, days, initial, floor, u, events.get(row.get("pid")));
            var early = series.stream().filter(p -> p.bufferGap().signum() > 0).findFirst();
            if (early.isEmpty()) {
                continue;
            }
            var worst =
                    Collections.min(series, Comparator.comparing(BalanceProjection.Point::closing));
            var impact =
                    series.stream()
                            .filter(p -> !p.exposed().isEmpty())
                            .map(p -> p.day() + " " + String.join("、", p.exposed()))
                            .toList();
            var changes =
                    series.stream()
                            .filter(p -> p.incoming().signum() > 0 || p.outgoing().signum() > 0)
                            .map(
                                    p ->
                                            p.day()
                                                    + " +"
                                                    + fmt(p.incoming())
                                                    + " −"
                                                    + fmt(p.outgoing())
                                                    + " = "
                                                    + fmt(p.closing()))
                            .toList();
            series.stream()
                    .filter(point -> point.shortage().signum() > 0)
                    .findFirst()
                    .ifPresent(
                            point -> {
                                var orders = point.exposed();
                                shortfalls
                                        .computeIfAbsent(point.day(), k -> new ArrayList<>())
                                        .add(
                                                name
                                                        + "预计缺"
                                                        + fmt(point.shortage())
                                                        + u
                                                        + "，恢复安全线需补"
                                                        + fmt(point.bufferGap())
                                                        + u
                                                        + (orders.isEmpty()
                                                                ? ""
                                                                : "，可能影响"
                                                                        + orders.getFirst()
                                                                        + (orders.size() > 1
                                                                                ? "等"
                                                                                        + orders
                                                                                                .size()
                                                                                        + "单"
                                                                                : "")));
                            });
            output.add(
                    Map.of(
                            "group",
                            name,
                            "values",
                            List.of(
                                    early.get().day().toString(),
                                    fmt(initial) + u + " / " + fmt(floor) + u,
                                    worst.day() + " " + fmt(worst.closing()) + u,
                                    fmt(worst.shortage()) + u,
                                    fmt(worst.bufferGap()) + u,
                                    impact.isEmpty() ? "未见订单缺口" : String.join("；", impact),
                                    changes.isEmpty() ? "无变动" : String.join("；", changes))));
        }
        output.sort(Comparator.comparing(r -> ((List<?>) r.get("values")).getFirst().toString()));
        var conditions =
                start
                        + " 至 "
                        + start.plusDays(days - 1)
                        + "（北京时间，含今天），"
                        + spec.get("opening")
                        + " + "
                        + in.get("path")
                        + "["
                        + in.get("active")
                        + "]的"
                        + in.get("quantity")
                        + " − "
                        + out.get("path")
                        + "["
                        + out.get("active")
                        + "]的"
                        + out.get("quantity")
                        + "。按主记录单位换算，按日末比较"
                        + spec.get("safety")
                        + "。逾期未到不计入，未执行的逾期需求计入今天。同日订单共同暴露，不推断分配顺序。";
        var summary =
                "未来"
                        + days
                        + "天，核对可见"
                        + root.label()
                        + rows.size()
                        + "条，预计短缺"
                        + shortfalls.values().stream().mapToInt(List::size).sum()
                        + "条，仅低于安全线"
                        + (output.size() - shortfalls.values().stream().mapToInt(List::size).sum())
                        + "条。"
                        + (shortfalls.isEmpty()
                                ? ""
                                : "首个缺口日 "
                                        + shortfalls.firstKey()
                                        + "，"
                                        + shortfalls.firstEntry().getValue().getFirst()
                                        + "。")
                        + "按预计到货推演，非实际履约；仅覆盖可见记录。";
        if (output.size() > 20) {
            summary += "仅展示最早的20条。";
        }
        return Map.of(
                "outcome",
                "aggregate_result",
                "dimension",
                "预计风险",
                "columns",
                List.of(
                        "首次风险日",
                        "可用量 / 安全线",
                        "最低余额日与数量",
                        "最大预计缺口",
                        "恢复安全线需补",
                        "可能受影响的订单",
                        "预计变动与日末余额"),
                "conditions",
                conditions,
                "asOf",
                now.toString(),
                "scanned",
                rows.size(),
                "count",
                output.size(),
                "rows",
                output.stream().limit(20).toList(),
                "partial",
                output.size() > 20,
                "summary",
                summary);
    }
}

package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.agent.provider.AnalysisActionCatalog.unique;
import static com.auraboot.framework.agent.provider.RelatedRecordQuery.unavailable;
import static com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId;

import com.auraboot.framework.agent.provider.RelatedRecordQuery.Node;
import com.auraboot.framework.agent.provider.RelatedSetQuery.Evaluation;

import java.math.BigDecimal;
import java.time.*;
import java.util.*;

/** Authorized date obligations with a cumulative or additive completion measure. */
final class DeadlinePlan {
    private static final Set<String> NUMERIC = Set.of("decimal", "number", "integer", "int");
    private final RelatedSetQuery sets;
    private final Node root;
    private final Map<?, ?> plan;
    private final String due, quantity, completed, priority;
    private final SetCriterion active, approved;
    private final String revised;
    private final Child settlement, extension;
    final Child action;

    record Child(Node node, String reference) {}

    record Finding(
            String id,
            String title,
            BigDecimal remaining,
            LocalDate effective,
            BigDecimal priority) {
        String caption() {
            return title
                    + " · 剩余 "
                    + remaining.stripTrailingZeros().toPlainString()
                    + " · 到期 "
                    + effective;
        }
    }

    private String label(String key) {
        if (!(plan.get(key) instanceof String value) || value.isBlank() || value.length() > 120)
            throw unavailable();
        return value;
    }

    private String field(Node node, String key, Set<String> types) {
        String name = label(key);
        String code = unique(node, name);
        if (code == null
                || !SetCriterion.definitions(node).containsKey(name)
                || !types.contains(node.fields().get(code).dataType())) throw unavailable();
        return code;
    }

    private SetCriterion choice(Node node, String key, String value) {
        String code = unique(node, label(key));
        if (code == null || !node.fields().get(code).choices().containsValue(label(value)))
            throw unavailable();
        return SetCriterion.parse(
                List.of(node),
                Map.of("level", 0, "field", label(key), "op", "eq", "value", label(value)),
                Instant.now());
    }

    private Child child(String key) {
        var path = sets.route(getCurrentTenantId(), root, List.of(label(key)));
        if (path.edges().size() != 1 || !path.edges().getFirst().reverse()) throw unavailable();
        return new Child(path.nodes().getLast(), path.edges().getFirst().field());
    }

    DeadlinePlan(RelatedSetQuery sets, Node root, Map<?, ?> plan) {
        this.sets = sets;
        this.root = root;
        this.plan = plan;
        if (!Set.of(
                                "due",
                                "quantity",
                                "completed",
                                "state",
                                "active",
                                "settlement",
                                "extension",
                                "decision",
                                "approved",
                                "revised",
                                "priority",
                                "action")
                        .containsAll(plan.keySet())
                || root.title() == null
                || !root.visible().contains(root.title())) throw unavailable();
        due = field(root, "due", Set.of("date"));
        quantity = field(root, "quantity", NUMERIC);
        active = choice(root, "state", "active");
        priority = plan.containsKey("priority") ? field(root, "priority", NUMERIC) : null;
        settlement = plan.containsKey("settlement") ? child("settlement") : null;
        completed = field(settlement == null ? root : settlement.node(), "completed", NUMERIC);
        if (settlement == null && completed.equals(quantity)) throw unavailable();
        extension = plan.containsKey("extension") ? child("extension") : null;
        if (extension == null
                && !Collections.disjoint(plan.keySet(), Set.of("revised", "decision", "approved")))
            throw unavailable();
        revised = extension == null ? null : field(extension.node(), "revised", Set.of("date"));
        approved = extension == null ? null : choice(extension.node(), "decision", "approved");
        action = child("action");
        if (action.node().title() == null || !action.node().label().endsWith("任务"))
            throw unavailable();
        var models = new HashSet<String>();
        for (var c : new Child[] {settlement, extension, action})
            if (c != null && !models.add(c.node().model())) throw unavailable();
    }

    private static BigDecimal number(Object value) {
        if (value == null) throw unavailable();
        BigDecimal n = new BigDecimal(value.toString());
        if (n.signum() < 0) throw unavailable();
        return n;
    }

    static LocalDate date(Object value) {
        if (value == null) throw unavailable();
        return LocalDate.parse(value.toString());
    }

    private List<Map<String, Object>> children(Child link, Set<String> ids, Set<String> codes) {
        if (link == null) return List.of();
        codes.add(link.node().model());
        return sets.readLinked(link.node().model(), link.reference(), ids, 500);
    }

    static BigDecimal balance(BigDecimal total, BigDecimal done) {
        if (total.signum() <= 0 || done.signum() < 0 || done.compareTo(total) > 0)
            throw unavailable();
        return total.subtract(done);
    }

    Evaluation evaluate(List<Map<String, Object>> rows, Instant now, String watch, boolean force) {
        var codes = new HashSet<>(Set.of(root.model()));
        Set<String> ids = new HashSet<>();
        for (var row : rows) if (active.test(row)) ids.add((String) row.get("pid"));
        var facts = new ArrayList<DeadlineIndex.Fact>();
        for (var row : children(settlement, ids, codes))
            facts.add(
                    new DeadlineIndex.Fact(
                            "amount/" + row.get("pid"),
                            (String) row.get(settlement.reference()),
                            number(row.get(completed)),
                            null));
        for (var row : children(extension, ids, codes))
            if (approved.test(row))
                facts.add(
                        new DeadlineIndex.Fact(
                                "date/" + row.get("pid"),
                                (String) row.get(extension.reference()),
                                BigDecimal.ZERO,
                                date(row.get(revised))));
        var delta = DeadlineIndex.apply(watch, facts, force);
        codes.add(action.node().model());
        var hits = new ArrayList<Finding>();
        var closed = new HashSet<String>();
        LocalDate today = now.atZone(ZoneId.of("Asia/Shanghai")).toLocalDate();
        for (var row : rows) {
            String id = (String) row.get("pid");
            if (!ids.contains(id)) continue;
            var total =
                    delta.totals().getOrDefault(id, new DeadlineIndex.Total(BigDecimal.ZERO, null));
            BigDecimal left =
                    balance(
                            number(row.get(quantity)),
                            settlement == null ? number(row.get(completed)) : total.amount());
            if (left.signum() == 0) {
                closed.add(id);
                continue;
            }
            LocalDate end = date(row.get(due));
            if (total.deadline() != null && total.deadline().isAfter(end)) end = total.deadline();
            if (end.isBefore(today))
                hits.add(
                        new Finding(
                                id,
                                RelatedAggregation.title(row.get(root.title())),
                                left,
                                end,
                                priority == null ? BigDecimal.ZERO : number(row.get(priority))));
        }
        hits.sort(
                Comparator.comparing(Finding::priority)
                        .reversed()
                        .thenComparing(Finding::effective)
                        .thenComparing(Finding::id));
        var titles = hits.stream().map(Finding::title).toList();
        var detail = hits.stream().limit(20).map(Finding::caption).toList();
        String conditions =
                label("state")
                        + "="
                        + label("active")
                        + "，"
                        + label("due")
                        + (extension == null
                                ? ""
                                : "与"
                                        + label("extension")
                                        + "中"
                                        + label("decision")
                                        + "="
                                        + label("approved")
                                        + "的"
                                        + label("revised")
                                        + "取最晚日")
                        + "早于今天（北京时间），"
                        + label("quantity")
                        + "减"
                        + (settlement == null ? "" : label("settlement") + "合计")
                        + label("completed")
                        + "大于零"
                        + (priority == null ? "" : "，按" + label("priority") + "降序")
                        + "。确认后创建"
                        + label("action");
        var receipt = new LinkedHashMap<String, Object>();
        if (watch != null) receipt.put("updatedGroups", delta.affected().size());
        receipt.put("outcome", "set_result");
        receipt.put("scope", "当前列表 · " + root.label());
        receipt.put("conditions", conditions);
        receipt.put("count", hits.size());
        receipt.put("scanned", rows.size());
        receipt.put("partial", hits.size() > 20);
        receipt.put("rows", detail);
        receipt.put("coverage", "仅按可见记录核算，请核实缺失明细。");
        receipt.put(
                "summary",
                conditions + "。仅核对可见记录，匹配 " + hits.size() + " 条。" + String.join("、", detail));
        receipt.put("asOf", now.toString());
        return new Evaluation(
                receipt, titles, hits.stream().map(Finding::id).toList(), codes, closed);
    }
}

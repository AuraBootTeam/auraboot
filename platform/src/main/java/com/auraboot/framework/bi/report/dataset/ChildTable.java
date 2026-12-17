package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.*;

import lombok.RequiredArgsConstructor;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.*;

/**
 * Correlate the authorized detail projection once for the whole block. A child may further restrict
 * this projection, never widen it or silently substitute a source.
 */
@Service
@RequiredArgsConstructor
class ChildTable {
    private final ObjectMapper json;
    private final UserPermissionService permissions;
    private final ReportStorageService storage;

    private JsonNode load(JsonNode request) {
        var user = MetaContext.getCurrentUserId();
        var tenant = MetaContext.getCurrentTenantId();
        if (tenant == null
                || user == null
                || !permissions.hasPermission(user, MetaPermission.REPORT_DEFINITION_VIEW))
            throw new AccessDeniedException("Child report access denied");
        var child = storage.findByCode(tenant, request.path("reportCode").asText());
        check(
                child != null
                        && tenant.equals(child.getTenantId())
                        && Objects.equals(child.getVersion(), request.path("revision").asInt()),
                "CHILD_REVISION");
        try {
            var doc = json.readTree(child.getDsl());
            ReportCompiler.compile(doc);
            return doc;
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Invalid stored child", e);
        }
    }

    record Projection(
            List<String> keys,
            Map<List<Object>, List<Map<String, Object>>> partitions,
            JsonNode child,
            JsonNode table,
            JsonNode data,
            JsonNode content,
            Map<String, Object> parameters,
            ReportCompiler.Plan plan) {
        Map<String, Object> arguments(Map<String, Object> context) {
            var args = new HashMap<>(parameters);
            for (var binding : content.path("bindings")) {
                if (binding.has("field")) {
                    var v = context.get(binding.path("field").asText());
                    check(v != null, "CHILD_SCOPE");
                    args.put(binding.path("parameter").asText(), v);
                }
            }
            return args;
        }

        String render(Map<String, Object> context) {
            var conditions = filters(data, arguments(context));
            var lines = new ArrayList<String>();
            var totals = new LinkedHashMap<String, BigDecimal>();
            var fields = new LinkedHashMap<String, String>();
            for (var total : table.path("totals")) {
                for (var measure : child.path("measures")) {
                    if (total.equals(measure.path("id"))) {
                        check("sum".equals(measure.path("op").asText()), "CHILD_TOTAL");
                        fields.put(measure.path("label").asText(), measure.path("field").asText());
                    }
                }
            }
            var partition = partitions.getOrDefault(DatasetReducer.key(context, keys), List.of());
            for (var row : partition) {
                if (!conditions.stream().allMatch(c -> c.accepts(row))) continue;
                var parts = new StringJoiner(" · ");
                for (var col : table.path("columns")) {
                    var value = row.get(col.path("field").asText());
                    parts.add(
                            value instanceof BigDecimal n
                                    ? ReportCalendar.decimal(n)
                                    : Objects.toString(value, "—"));
                }
                lines.add(parts.toString());
                fields.forEach(
                        (label, field) -> {
                            if (row.get(field) != null)
                                totals.merge(
                                        label,
                                        (BigDecimal) typed(row.get(field), "decimal"),
                                        BigDecimal::add);
                        });
            }
            if (table.path("grandTotal").asBoolean())
                totals.forEach((label, v) -> lines.add(label + " Σ " + ReportCalendar.decimal(v)));
            String text = String.join("\n", lines);
            check(text.length() <= 32767, "CHILD_TEXT_LIMIT");
            return text;
        }
    }

    Projection bind(
            JsonNode content,
            JsonNode relation,
            JsonNode masterSource,
            List<Map<String, Object>> rows,
            Map<String, Object> params) {
        return project(load(content), content, relation, masterSource, rows, params);
    }

    static Projection project(
            JsonNode child,
            JsonNode content,
            JsonNode relation,
            JsonNode parentData,
            List<Map<String, Object>> rows,
            Map<String, Object> params) {
        boolean grid = child.at("/layout/kind").asText().equals("cellGrid");
        var table = child.at("/layout/blocks/0");
        check(
                grid
                        || child.at("/layout/blocks").size() == 1
                                && "table".equals(table.path("kind").asText())
                                && child.path("datasets").size() == 1,
                "CHILD_TABLE");
        var data = child.at("/datasets/0");
        if (grid)
            check(
                    child.at("/layout/dataset").equals(data.path("id"))
                            && !child.at("/layout").has("imprint"),
                    "CHILD_MASTER");
        for (var dataset : child.path("datasets")) {
            check(
                    dataset.path("source").equals(parentData.path("source"))
                            && dataset.path("grain").equals(parentData.path("grain")),
                    "CHILD_SOURCE");
            var fields = new HashMap<String, String>();
            for (var f : parentData.path("fields"))
                fields.put(f.path("id").asText(), f.path("type").asText());
            for (var f : dataset.path("fields"))
                check(
                        f.path("type").asText().equals(fields.get(f.path("id").asText())),
                        "CHILD_FIELD");
        }
        var args = new HashMap<String, Object>();
        var correlated = new HashMap<String, String>();
        for (var b : content.path("bindings")) {
            String name = b.path("parameter").asText();
            if (b.has("field")) correlated.put(name, b.path("field").asText());
            else args.put(name, params.get(b.path("param").asText()));
        }
        for (var arg : data.at("/source/args")) {
            var id = arg.at("/value/param").asText();
            if (!id.isBlank())
                check(
                        args.containsKey(id) && Objects.equals(args.get(id), params.get(id)),
                        "CHILD_ARGUMENT");
        }
        var keys = names(relation.path("keys"), "master");
        var detail = names(relation.path("keys"), "detail");
        for (int i = 0; i < keys.size(); i++) {
            boolean bound = false;
            for (var f : data.path("filters")) {
                if ("eq".equals(f.path("operator").asText())
                        && detail.get(i).equals(f.path("field").asText())
                        && keys.get(i).equals(correlated.get(f.at("/value/param").asText())))
                    bound = true;
            }
            check(bound, "CHILD_SCOPE");
        }
        Map<List<Object>, List<Map<String, Object>>> partitions = new HashMap<>();
        for (var row : rows)
            partitions
                    .computeIfAbsent(DatasetReducer.key(row, detail), k -> new ArrayList<>())
                    .add(row);
        return new Projection(
                keys,
                partitions,
                child,
                table,
                data,
                content,
                args,
                grid ? ReportCompiler.compile(child) : null);
    }

    static final class Budget {
        int remaining = 100000;
        int renders = 512;

        void debit(int count) {
            remaining -= count;
            check(remaining >= 0, "CHILD_WORK");
        }
    }

    PaperLayout.Plan nested(Projection p, Map<String, Object> context, int depth, Budget budget) {
        check(depth < 4 && --budget.renders >= 0, "CHILD_LIMIT");
        var doc = p.child();
        var supplied = new HashMap<String, JsonNode>();
        p.arguments(context)
                .forEach(
                        (name, value) -> {
                            if (value != null) supplied.put(name, json.valueToTree(value));
                        });
        var args = DatasetValues.parameters(doc.path("parameters"), supplied);
        var rows = p.partitions.getOrDefault(DatasetReducer.key(context, p.keys), List.of());
        budget.debit(rows.size());
        var primary = filters(p.data, args);
        var filtered =
                rows.stream()
                        .filter(row -> primary.stream().allMatch(f -> f.accepts(row)))
                        .toList();
        var reducer = new DatasetReducer(p.plan, Math.min(5000, DatasetReader.GROUP_CAP));
        var calendar = new ReportCalendar(p.plan, args, reducer);
        var instances = new ReportInstances(p.plan, reducer, args);
        for (var ds : doc.path("datasets")) {
            String id = ds.path("id").asText();
            var grain = names(ds.path("grain"), null);
            var predicates = filters(ds, args);
            budget.debit(filtered.size());
            for (var row : filtered) {
                if (!predicates.stream().allMatch(f -> f.accepts(row))) continue;
                reducer.accept(id, grain, row);
                calendar.accept(id, row, false);
                instances.add(id, row);
            }
        }
        var cells =
                instances.finish(
                        reducer.finish(), calendar.finish(), null, this, depth + 1, budget);
        budget.debit(cells.size());
        var page = PaperLayout.render(doc, cells, p.plan.digest(), null);
        check(page.pages().size() == 1, "CHILD_PAGINATION");
        var inner = page.pages().getFirst();
        budget.debit(Math.multiplyExact(inner.widths().size(), inner.lines().size()));
        return page;
    }
}

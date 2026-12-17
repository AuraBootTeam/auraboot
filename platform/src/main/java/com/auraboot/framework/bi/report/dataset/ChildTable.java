package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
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
            Map<String, Object> parameters) {
        String render(Map<String, Object> context) {
            var args = new HashMap<>(parameters);
            for (var binding : content.path("bindings")) {
                if (binding.has("field")) {
                    var v = context.get(binding.path("field").asText());
                    check(v != null, "CHILD_SCOPE");
                    args.put(binding.path("parameter").asText(), v);
                }
            }
            var conditions = filters(data, args);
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
        var table = child.at("/layout/blocks/0");
        check(
                child.at("/layout/blocks").size() == 1
                        && "table".equals(table.path("kind").asText())
                        && child.path("datasets").size() == 1,
                "CHILD_TABLE");
        var data = child.at("/datasets/0");
        check(
                data.path("source").equals(parentData.path("source"))
                        && data.path("grain").equals(parentData.path("grain")),
                "CHILD_SOURCE");
        var fields = new HashMap<String, String>();
        for (var f : parentData.path("fields"))
            fields.put(f.path("id").asText(), f.path("type").asText());
        for (var f : data.path("fields"))
            check(f.path("type").asText().equals(fields.get(f.path("id").asText())), "CHILD_FIELD");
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
        return new Projection(keys, partitions, child, table, data, content, args);
    }
}

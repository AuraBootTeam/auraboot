package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.fasterxml.jackson.databind.JsonNode;

import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.util.*;
import java.util.function.Function;

/** Typed shuffle. Decimal text and hidden aggregate parts must survive a node boundary. */
public final class PreparationExchange {
    private PreparationExchange() {}

    public record State(
            String op, BigDecimal sum, BigDecimal count, BigDecimal bound, List<String> keys) {}

    public record Wire(
            List<JsonNode> fields,
            List<String> grain,
            List<List<String>> rows,
            Map<String, Map<String, State>> states) {
        public static Wire pack(Preparation.Table table) {
            var data = new ArrayList<List<String>>();
            var states = new TreeMap<String, Map<String, State>>();
            var ids = table.fields().stream().map(f -> f.path("id").asText()).toList();
            for (var row : table.rows()) {
                data.add(ids.stream().map(k -> Objects.toString(row.get(k), null)).toList());
                if (row instanceof SharedRow source && !source.parts.isEmpty()) {
                    var parts = new TreeMap<String, State>();
                    source.parts.forEach(
                            (k, p) ->
                                    parts.put(
                                            k,
                                            new State(
                                                    p.op,
                                                    p.numerator,
                                                    p.denominator,
                                                    p.bound,
                                                    p.keys == null
                                                            ? null
                                                            : p.keys.stream()
                                                                    .map(Object::toString)
                                                                    .sorted()
                                                                    .toList())));
                    states.put(String.valueOf(data.size()), parts);
                }
            }
            return new Wire(table.fields(), table.grain(), data, states);
        }

        public Preparation.Table unpack() {
            var data = new ArrayList<Map<String, Object>>();
            for (var values : rows) {
                var row = new SharedRow();
                for (int i = 0; i < fields.size(); i++) {
                    var f = fields.get(i);
                    var v = values.get(i);
                    row.put(
                            f.path("id").asText(),
                            v != null && f.path("type").asText().equals("boolean")
                                    ? Boolean.valueOf(v)
                                    : DatasetValues.typed(v, f.path("type").asText()));
                }
                data.add(row);
                var parts = states.get(String.valueOf(data.size()));
                if (parts != null)
                    parts.forEach(
                            (k, s) -> {
                                var p = new SharedRow.Part(s.op);
                                p.numerator = s.sum;
                                p.denominator = s.count;
                                p.bound = s.bound;
                                if (s.keys != null) p.keys = new HashSet<>(s.keys);
                                row.parts.put(k, p);
                            });
            }
            return new Preparation.Table(fields, grain, data);
        }
    }

    public record Task(
            Wire input,
            Map<String, Wire> sources,
            List<JsonNode> steps,
            JsonNode policy,
            boolean finish) {}

    public record Page(Wire table, List<Preparation.Stage> stages, int operators, int statements) {}

    public static Page run(Task task, JdbcTemplate db, Function<Object, String> encode) {
        require(task.steps.size() <= 32, 413, "PREP_LIMIT");
        var sql = new PreparationSql(db, encode);
        var extra = new HashMap<String, Preparation.Table>();
        task.sources.forEach((k, v) -> extra.put(k, v.unpack()));
        var r =
                Preparation.work(
                        task.input.unpack(), extra, task.steps, task.policy, task.finish, sql);
        return new Page(Wire.pack(r.table()), r.stages(), sql.operators, sql.statements);
    }
}

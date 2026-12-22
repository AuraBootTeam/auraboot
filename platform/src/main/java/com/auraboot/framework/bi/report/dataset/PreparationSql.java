package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.fasterxml.jackson.databind.JsonNode;

import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.Function;

/**
 * Compile adjacent selections, stable orders and first-row windows over the authorized exchange.
 * SQL identifiers are generated offsets. All user values and column names are parameters.
 */
final class PreparationSql {
    private static final Map<String, String> OPS =
            Map.of("eq", "=", "ne", "<>", "gt", ">", "ge", ">=", "lt", "<", "le", "<=");
    private final JdbcTemplate db;
    private final Function<Object, String> encode;
    int operators, statements;

    PreparationSql(JdbcTemplate db, Function<Object, String> encode) {
        this.db = db;
        this.encode = encode;
    }

    private static boolean number(String type) {
        return Set.of("integer", "decimal").contains(type);
    }

    static int compare(Object a, Object b, String type) {
        if (number(type))
            return new BigDecimal(a.toString()).compareTo(new BigDecimal(b.toString()));
        return Arrays.compareUnsigned(
                a.toString().getBytes(StandardCharsets.UTF_8),
                b.toString().getBytes(StandardCharsets.UTF_8));
    }

    List<List<Map<String, Object>>> run(Preparation.Table table, List<JsonNode> steps) {
        var types = new HashMap<String, String>();
        table.fields().forEach(f -> types.put(f.path("id").asText(), f.path("type").asText()));
        var sql =
                new StringBuilder(
                        "WITH s0 AS (SELECT v,i,i AS pos FROM jsonb_array_elements(?::jsonb) WITH"
                                + " ORDINALITY AS x(v,i))");
        var args = new ArrayList<Object>();
        args.add(null);
        var selects = new StringJoiner(" UNION ALL ");
        int n = 0;
        for (var step : steps) {
            String kind = step.path("kind").asText(),
                    field = step.path("field").asText(),
                    type = types.get(field),
                    op = step.path("op").asText();
            String prev = "s" + n;
            if (kind.equals("filter")) {
                if (type == null
                        || !(number(type) || "string".equals(type))
                        || !(OPS.containsKey(op) || "contains".equals(op))) break;
                if (!number(type) && !Set.of("contains", "eq", "ne").contains(op)) break;
                String value = step.path("value").asText("");
                require(value.length() <= 512, 422, "VALUE");
                String expr;
                if (op.equals("contains")) {
                    require(!number(type), 422, "FILTER");
                    expr = "strpos(v->>CAST(? AS text),?)>0";
                    args.add(field);
                    args.add(value);
                } else {
                    args.add(field);
                    if (number(type)) {
                        expr = "(v->>CAST(? AS text))::numeric " + OPS.get(op) + " ?";
                        args.add(new BigDecimal(DatasetValues.typed(value, type).toString()));
                    } else {
                        expr = "(v->>CAST(? AS text)) COLLATE \"C\" " + OPS.get(op) + " ?";
                        args.add(value);
                    }
                }
                sql.append(",s" + (++n) + " AS (SELECT * FROM " + prev + " WHERE " + expr + ")");
            } else if (kind.equals("sort")) {
                if (type == null) break;
                String direction = step.path("direction").asText();
                require(Set.of("asc", "desc").contains(direction), 422, "DIRECTION");
                String expr =
                        number(type)
                                ? "(v->>CAST(? AS text))::numeric"
                                : "(v->>CAST(? AS text)) COLLATE \"C\"";
                args.add(field);
                sql.append(
                        ",s"
                                + (++n)
                                + " AS (SELECT v,i,row_number() OVER(ORDER BY "
                                + expr
                                + (direction.equals("asc") ? " ASC" : " DESC")
                                + " NULLS LAST,pos) pos FROM "
                                + prev
                                + ")");
            } else if (kind.equals("dedupe")) {
                var keys = DatasetValues.names(step.path("keys"), null);
                require(
                        !keys.isEmpty()
                                && keys.size() <= 64
                                && new HashSet<>(keys).size() == keys.size()
                                && types.keySet().containsAll(keys),
                        422,
                        "LIST");
                var expr = new StringJoiner(",");
                for (String key : keys) {
                    expr.add("v->CAST(? AS text)");
                    args.add(key);
                }
                sql.append(
                        ",s"
                                + (++n)
                                + " AS (SELECT v,i,pos FROM (SELECT *,row_number() OVER(PARTITION"
                                + " BY "
                                + expr
                                + " ORDER BY pos) AS rn FROM "
                                + prev
                                + ") t WHERE rn=1)");
            } else break;
            selects.add("SELECT " + n + " stage, i,pos FROM s" + n);
        }
        var result = new ArrayList<List<Map<String, Object>>>();
        if (n == 0) return result;
        require((long) n * table.rows().size() <= 1000000, 413, "LIMIT");
        for (int i = 0; i < n; i++) result.add(new ArrayList<>());
        args.set(0, encode.apply(table.rows()));
        db.query(
                sql + " " + selects + " ORDER BY stage,pos",
                (org.springframework.jdbc.core.RowCallbackHandler)
                        r -> result.get(r.getInt(1) - 1).add(table.rows().get(r.getInt(2) - 1)),
                args.toArray());
        operators += n;
        statements++;
        return result;
    }
}

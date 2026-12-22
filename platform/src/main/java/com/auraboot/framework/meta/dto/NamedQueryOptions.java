package com.auraboot.framework.meta.dto;

import com.auraboot.framework.meta.security.SqlSafetyUtils;
import com.auraboot.framework.meta.util.NamedQueryQueryParseUtils;

import java.util.*;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

/** Internal window over the already authorized, unmasked PostgreSQL projection. */
public record NamedQueryOptions(
        String key,
        String label,
        String parent,
        List<Filter> filters,
        Set<String> required,
        String search,
        String afterLabel,
        String afterValue,
        int skip,
        int take) {
    public record Filter(String field, List<String> values, boolean exclude) {}

    private static final String TRIM =
            IntStream.rangeClosed(1, 32)
                    .mapToObj(Character::toString)
                    .collect(Collectors.joining());

    private static String column(String name, Set<String> selected) {
        if (!selected.contains(name)) throw new IllegalArgumentException("Unknown option column");
        SqlSafetyUtils.validateIdentifier(name, "option field");
        return NamedQueryQueryParseUtils.quotedIdentifier(name);
    }

    private static String bind(Map<String, Object> params, String name, Object value) {
        String key = "ab_option_" + name;
        if (params.containsKey(key))
            throw new IllegalArgumentException("Reserved option parameter");
        params.put(key, value);
        return "#{params." + key + "}";
    }

    public String wrap(String scoped, Set<String> selected, Map<String, Object> params) {
        return wrap(scoped, selected, params, false);
    }

    String wrap(String scoped, Set<String> selected, Map<String, Object> params, boolean physical) {
        if (skip < 0 || take < 1 || take > 21)
            throw new IllegalArgumentException("Invalid option window");
        var trim = bind(params, "trim", TRIM);
        String id = "btrim(" + column(key, selected) + "::text," + trim + ")";
        String title = "btrim(" + column(label, selected) + "::text," + trim + ")";
        String tree = parent.isEmpty() ? "NULL::text" : column(parent, selected) + "::text";
        StringBuilder allowed = new StringBuilder("TRUE");
        int index = 0;
        for (Filter filter : filters) {
            String field = column(filter.field(), selected);
            if (filter.values().isEmpty()) {
                allowed.append(" AND FALSE");
                continue;
            }
            var args = new StringJoiner(",");
            for (String v : filter.values()) args.add(bind(params, "filter" + index++, v));
            allowed.append(" AND ")
                    .append(field)
                    .append("::text ")
                    .append(filter.exclude() ? "NOT IN (" : "IN (")
                    .append(args)
                    .append(")");
        }
        String checks =
                required.isEmpty()
                        ? "FALSE"
                        : required.stream()
                                .map(n -> column(n, selected) + " IS NULL")
                                .collect(Collectors.joining(" OR "));
        // UTF-8 byte order agrees with UTF-16 for BMP text. Outside this domain the caller
        // repeats the standard authorized projection, including Unicode lowercasing.
        String unsupported =
                bind(
                        params,
                        "unsupported",
                        search.isEmpty() ? "[^\001-\uffff]" : "[^\001-\177\u3400-\u9fff]");
        String match =
                search.isEmpty()
                        ? "TRUE"
                        : "strpos(translate(n || ' ' || k, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',"
                                + " 'abcdefghijklmnopqrstuvwxyz'),"
                                + bind(params, "search", search)
                                + ")>0";
        String cursor =
                afterLabel == null
                        ? "TRUE"
                        : "(convert_to(n,'UTF8'),convert_to(k,'UTF8')) > (convert_to("
                                + bind(params, "label", afterLabel)
                                + ",'UTF8'),convert_to("
                                + bind(params, "value", afterValue)
                                + ",'UTF8'))";
        return """
SELECT ab_fallback,ab_ambiguous,ab_value,ab_label,ab_parent%s FROM (
WITH raw_options AS (
   SELECT %s AS k, %s AS n, %s AS p, (%s) AS allowed, (%s) AS invalid%s
   FROM (%s) AS scoped_report
), candidates AS (
   SELECT DISTINCT k,n,p%s FROM raw_options WHERE allowed
     AND length(k) BETWEEN 1 AND 512 AND length(n) BETWEEN 1 AND 512 AND %s %s
), metadata AS (
   SELECT COALESCE(bool_or(invalid OR (allowed AND (k ~ %s OR n ~ %s))),false) AS ab_fallback,
          EXISTS (SELECT 1 FROM candidates GROUP BY k HAVING count(*)>1) AS ab_ambiguous
   FROM raw_options
), page_options AS (
   SELECT k,n,p%s FROM candidates WHERE %s ORDER BY convert_to(n,'UTF8'),convert_to(k,'UTF8') LIMIT %d OFFSET %d
)
SELECT ab_fallback, ab_ambiguous,k AS ab_value,n AS ab_label,p AS ab_parent%s
FROM metadata LEFT JOIN page_options ON TRUE
) AS option_window ORDER BY convert_to(ab_label,'UTF8'),convert_to(ab_value,'UTF8')
"""
                .formatted(
                        physical ? ",ab_pick" : "",
                        id,
                        title,
                        tree,
                        allowed,
                        physical ? "(" + allowed + ") AND (" + checks + ")" : checks,
                        physical ? ",__ab_auth_pid AS ab_row" : "",
                        scoped,
                        physical ? ",min(ab_row) AS ab_pick" : "",
                        match,
                        physical ? "GROUP BY k,n,p" : "",
                        unsupported,
                        unsupported,
                        physical ? ",ab_pick" : "",
                        cursor,
                        take,
                        skip,
                        physical ? ",ab_pick" : "");
    }
}

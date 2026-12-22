package com.auraboot.framework.meta.dto;

import com.auraboot.framework.meta.security.SqlSafetyUtils;
import com.auraboot.framework.meta.util.NamedQueryQueryParseUtils;

import java.util.*;

/** Numeric partial states over a bounded, scoped projection. Never accepts SQL expressions. */
public record NamedQueryPartials(String grain, String dimension, String amount) {
    public static final class SourceLimit extends RuntimeException {}

    public static final int BATCH = 4096;

    public String wrap(String scoped, List<String> selected) {
        var fields = Set.of(grain, dimension, amount);
        if (selected.size() != 3 || !fields.equals(Set.copyOf(selected)))
            throw new IllegalArgumentException("Invalid partial projection");
        for (var id : fields) SqlSafetyUtils.validateIdentifier(id, "partial field");
        // The first ten singleton states preserve the source sample. Validate grain across batch
        // boundaries.
        return """
SELECT MIN(pos) AS firstpos, MIN(g) AS firstgrain, k AS bucket,
COUNT(*) AS nrows, COUNT(v) AS nvalues, SUM(v) AS total, MIN(v) AS lo, MAX(v) AS hi,
COUNT(*) FILTER (WHERE g IS NULL OR k IS NULL OR g=prev OR g<>trunc(g) OR k<>trunc(k)) AS invalid
FROM (
SELECT g,k,v,row_number() OVER w AS pos,lag(g) OVER w AS prev
FROM (SELECT %s::numeric AS g,%s::numeric AS k,%s::numeric AS v FROM (%s) AS limited_input) AS projected
WINDOW w AS (ORDER BY g)
) AS numbered
GROUP BY k, CASE WHEN pos<=10 THEN -pos ELSE (pos-11)/%d END
ORDER BY firstpos
"""
                .formatted(quoted(grain), quoted(dimension), quoted(amount), scoped, BATCH);
    }

    private static String quoted(String id) {
        return NamedQueryQueryParseUtils.quotedIdentifier(id);
    }
}

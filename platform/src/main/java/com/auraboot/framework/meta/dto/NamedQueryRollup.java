package com.auraboot.framework.meta.dto;

import com.auraboot.framework.meta.security.SqlSafetyUtils;
import com.auraboot.framework.meta.util.NamedQueryQueryParseUtils;

import org.springframework.security.access.AccessDeniedException;

import java.util.*;

/** Server-only SUM over an already scoped, projected named query. No free-form expressions. */
public record NamedQueryRollup(List<String> dimensions, List<String> amounts) {
    public NamedQueryRollup {
        dimensions = List.copyOf(dimensions);
        amounts = List.copyOf(amounts);
    }

    public String wrap(String scoped, Set<String> selected, Set<String> masked) {
        var fields = new LinkedHashSet<>(dimensions);
        fields.addAll(amounts);
        if (dimensions.isEmpty()
                || amounts.isEmpty()
                || fields.size() != dimensions.size() + amounts.size()
                || !fields.equals(selected)
                || !Collections.disjoint(masked, fields))
            throw new AccessDeniedException("Invalid or protected aggregation projection");
        for (var field : fields) SqlSafetyUtils.validateIdentifier(field, "rollup column");
        String keys =
                String.join(
                        ", ",
                        dimensions.stream()
                                .map(NamedQueryQueryParseUtils::quotedIdentifier)
                                .toList());
        StringJoiner select = new StringJoiner(", ");
        select.add(keys);
        for (var amount : amounts) {
            String id = NamedQueryQueryParseUtils.quotedIdentifier(amount);
            select.add("SUM(" + id + ") AS " + id);
        }
        return "SELECT "
                + select
                + " FROM ("
                + scoped
                + ") AS report_input GROUP BY "
                + keys
                + " ORDER BY "
                + keys;
    }
}

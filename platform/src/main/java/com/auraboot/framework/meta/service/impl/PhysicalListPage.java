package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.impl.QueryBuilderServiceImpl.QueryBuilderImpl;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/** Exact offset pages in a repeatable-read snapshot. Cursor and custom SQL stay on their own paths. */
record PhysicalListPage(List<Map<String, Object>> rows, Long total) {
    static final int LOOKAHEAD = 1024;
    static final String MATCHES = "__ab_page_matches";
    static final int DEEP_OFFSET = 4096;
    private static final Pattern ASCII_TRIGRAM = Pattern.compile("[a-zA-Z0-9]{3}");

    static PhysicalListPage fetch(DynamicDataMapper mapper, QueryBuilderImpl query, String sql,
                                  Map<String, Object> args, long offset, Integer size, String keyword) {
        if (query == null || size == null || size < 1 || size > 1000 || offset < 0
                || !query.stableOffset(size, offset)) {
            return new PhysicalListPage(mapper.selectByQuery(sql, args), null);
        }
        if (offset >= DEEP_OFFSET) {
            long count = mapper.countByQuery(query.exactCountSql(), args);
            if (count <= offset) return new PhysicalListPage(new ArrayList<>(), count);
            int take = (int) Math.min(size, count - offset);
            long skip = count - offset - take;
            boolean reverse = skip < offset;
            int nearest = Math.toIntExact(Math.min(skip, offset));
            var rows = new ArrayList<>(mapper.selectByQuery(query.offsetSql(take, nearest, reverse), args));
            if (reverse) Collections.reverse(rows);
            return new PhysicalListPage(rows, count);
        }
        // Short patterns and scripts without an ASCII trigram often require a full scan.
        // An unbounded window would spool every wide row for high-frequency matches.
        if (offset == 0 && keyword != null && !keyword.isBlank() && !ASCII_TRIGRAM.matcher(keyword).find()
                && query.getSelectFields().stream().noneMatch(field -> field.contains(MATCHES) || field.equals("*"))) {
            var rows = mapper.selectByQuery(query.searchProbeSql(), args);
            Long exact = null;
            for (var row : rows) {
                var value = row.remove(MATCHES);
                if (row == rows.getFirst() && value instanceof Number n && n.longValue() <= LOOKAHEAD)
                    exact = n.longValue();
            }
            return new PhysicalListPage(rows, exact);
        }
        return new PhysicalListPage(mapper.selectByQuery(sql, args), null);
    }
}

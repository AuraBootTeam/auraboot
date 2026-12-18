package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.meta.dto.NamedQueryOptions;
import com.auraboot.framework.meta.dto.NamedQueryTestRequest;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.util.*;
import java.util.regex.Pattern;

class NamedOptionWindowTest {
    private static final Set<String> FIELDS = Set.of("code", "label", "parent", "area");

    private NamedQueryOptions window(String search, String label, String key, int skip) {
        return new NamedQueryOptions(
                "code",
                "label",
                "parent",
                List.of(new NamedQueryOptions.Filter("area", List.of("East"), false)),
                Set.of("code"),
                search,
                label,
                key,
                skip,
                21);
    }

    private List<Map<String, Object>> query(String sql, NamedQueryOptions window) {
        var args = new HashMap<String, Object>();
        var query = window.wrap(sql, FIELDS, args);
        new com.auraboot.framework.meta.service.SecureSqlRewriter().referencedTables(query);
        com.auraboot.framework.meta.mapper.DynamicSqlProvider.selectByQuery(
                Map.of("sql", query, "params", args));
        var values = new ArrayList<>();
        String prepared =
                Pattern.compile("#\\{params[.]([a-zA-Z0-9_]+)}")
                        .matcher(query)
                        .replaceAll(
                                m -> {
                                    values.add(args.get(m.group(1)));
                                    return "?";
                                });
        return new JdbcTemplate(
                        new DriverManagerDataSource(System.getenv("REPORT_RUNTIME_TEST_URL")))
                .queryForList(prepared, values.toArray());
    }

    @Test
    void serverOnlyDescriptorAndBoundValues() throws Exception {
        var req = new NamedQueryTestRequest();
        req.setReportOptions(window("literal%_", "A", "B", 0));
        assertFalse(new ObjectMapper().writeValueAsString(req).contains("reportOptions"));
        assertNull(
                new ObjectMapper()
                        .readValue("{\"reportOptions\":{}}", NamedQueryTestRequest.class)
                        .getReportOptions());
        var params = new HashMap<String, Object>();
        var sql = req.getReportOptions().wrap("select 1", FIELDS, params);
        var physical =
                req.getReportOptions().wrap("SELECT * FROM mt_orders", FIELDS, new HashMap<>());
        assertEquals(
                Set.of("mt_orders"),
                new com.auraboot.framework.meta.service.SecureSqlRewriter()
                        .referencedTables(physical));
        assertFalse(sql.contains("literal%_"));
        assertTrue(params.containsValue("literal%_"));
        assertThrows(
                IllegalArgumentException.class,
                () -> req.getReportOptions().wrap("select 1", Set.of("code"), new HashMap<>()));
    }

    @Test
    @EnabledIfEnvironmentVariable(
            named = "REPORT_RUNTIME_TEST_URL",
            matches = "jdbc:postgresql://localhost:[0-9]+/rpt_[a-z0-9_]+")
    void duplicateRowsAndKeysetPaging() {
        String sql =
                "SELECT CASE WHEN i=0 THEN extra.code ELSE ' K'||lpad((i%23)::text,2,'0')||' ' END"
                    + " AS code, CASE WHEN i=0 THEN extra.label ELSE 'Same' END AS label, CASE WHEN"
                    + " i=0 THEN extra.parent ELSE 'P' END AS parent, CASE WHEN i=0 THEN extra.area"
                    + " ELSE 'East' END AS area FROM generate_series(0,2300) AS series(i) CROSS"
                    + " JOIN (VALUES ('X','Private','P','West')) AS extra(code,label,parent,area)";
        var rows = query(sql, window("", null, null, 0));
        assertEquals(21, rows.size());
        assertEquals("K00", rows.get(0).get("ab_value"));
        assertEquals("K19", rows.get(19).get("ab_value"));
        var page = query(sql, window("", null, null, 20));
        assertEquals(3, page.size());
        assertEquals(
                page,
                query(
                        sql.replace("'X','Private','P','West'", "'A','Before','P','East'"),
                        window("", "Same", "K19", 0)));
        assertEquals(false, page.get(0).get("ab_ambiguous"));
        assertEquals(false, page.get(0).get("ab_fallback"));
        assertEquals("K01", query(sql, window("same k01", null, null, 0)).get(0).get("ab_value"));
        assertNull(query(sql, window("private", null, null, 0)).get(0).get("ab_value"));
        assertEquals(
                true,
                query(
                                sql.replace("'X','Private','P','West'", "'K00','Same','Q','East'"),
                                window("", "Z", "Z", 0))
                        .get(0)
                        .get("ab_ambiguous"));
        assertEquals(
                true,
                query(
                                sql.replace("'X','Private','P','West'", "'K23','😀','P','East'"),
                                window("", null, null, 0))
                        .get(0)
                        .get("ab_fallback"));
        assertEquals(
                true,
                query(
                                sql.replace("'X','Private','P','West'", "null,'缺失','P','East'"),
                                window("", null, null, 0))
                        .get(0)
                        .get("ab_fallback"));
        assertEquals(
                false,
                query(
                                sql.replace("'X','Private','P','West'", "'A','华东','P','East'"),
                                window("华东", null, null, 0))
                        .get(0)
                        .get("ab_fallback"));
    }
}

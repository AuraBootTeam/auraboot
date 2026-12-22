package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.organization.service.DepartmentOptions;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.util.*;
import java.util.regex.Pattern;

class PhysicalWindowTest {
    private static final String NAME = "org_dept_name", PARENT = "org_dept_parent_id";

    private static PhysicalWindow plan(String term) {
        return new PhysicalWindow(
                new NamedQueryOptions(
                        "code",
                        "label",
                        "",
                        List.of(new NamedQueryOptions.Filter("area", List.of("east"), false)),
                        Set.of("label"),
                        term,
                        null,
                        null,
                        0,
                        21),
                Set.of("code", "label", "area"));
    }

    @Test
    void internalOnlyAndRejectsUnsafeProjection() throws Exception {
        var plan = plan("a%_");
        var request = DynamicQueryRequest.builder().physicalWindow(plan).build();
        assertFalse(new ObjectMapper().writeValueAsString(request).contains("physicalWindow"));
        var model =
                ModelDefinition.builder()
                        .code("test")
                        .fields(
                                plan.fields().stream()
                                        .map(
                                                k ->
                                                        FieldDefinition.builder()
                                                                .code(k)
                                                                .columnName(k)
                                                                .build())
                                        .toList())
                        .build();
        assertTrue(plan.supports(model, Set.of("unrelated")));
        assertFalse(plan.supports(model, Set.of("area")));
        assertFalse(plan.supports(model, Set.of("label")));
        model.getFields().getFirst().setVirtualType("transient");
        assertFalse(plan.supports(model, Set.of()));
        var args = new HashMap<String, Object>();
        assertFalse(plan.wrap("SELECT * FROM source", args).contains("a%_"));
        assertTrue(args.containsValue("a%_"));
    }

    @Test
    void directoryChecksAncestorsAndDropsUnreachableNodes() {
        var service = mock(DynamicDataService.class);
        when(service.list(eq("org_department"), any()))
                .thenAnswer(
                        call -> {
                            DynamicQueryRequest request = call.getArgument(1);
                            var rows = new ArrayList<Map<String, Object>>();
                            rows.add(
                                    new HashMap<>(
                                            Map.of(
                                                    "pid", "child", NAME, "Hidden", PARENT,
                                                    "missing")));
                            if (request.getPageSize() == 1) rows.clear();
                            request.getPhysicalWindow().accept(rows);
                            return PaginationResult.of(rows, (long) rows.size(), 1, 21);
                        });
        var q = new DepartmentOptions.Query(false, "", 0, List.of("child"), null);
        assertEquals(
                new DepartmentOptions.Page(List.of(), false, List.of()),
                DepartmentOptions.read(q, service, List::of));
        verify(service, times(2)).list(eq("org_department"), any());
        assertThrows(
                org.springframework.web.server.ResponseStatusException.class,
                () ->
                        DepartmentOptions.read(
                                new DepartmentOptions.Query(true, "", -1, List.of(), null),
                                service,
                                List::of));
    }

    private List<Map<String, Object>> execute(PhysicalWindow plan, String source) {
        var params = new HashMap<String, Object>();
        var sql = plan.wrap(source, params);
        com.auraboot.framework.meta.mapper.DynamicSqlProvider.selectByQuery(
                Map.of("sql", sql, "params", params));
        var values = new ArrayList<>();
        var prepared =
                Pattern.compile("#\\{params[.]([a-zA-Z0-9_]+)}")
                        .matcher(sql)
                        .replaceAll(
                                m -> {
                                    assertTrue(params.containsKey(m.group(1)));
                                    values.add(params.get(m.group(1)));
                                    return "?";
                                });
        return new JdbcTemplate(
                        new DriverManagerDataSource(System.getenv("REPORT_RUNTIME_TEST_URL")))
                .queryForList(prepared, values.toArray());
    }

    @Test
    @EnabledIfEnvironmentVariable(
            named = "REPORT_RUNTIME_TEST_URL",
            matches = "jdbc:postgresql://localhost:[0-9]+/rpt_[a-z0-9_]+")
    void sqlBoundsProjectionAndChecksConflictsOutsideThePage() {
        String sql =
                "SELECT i::text AS __ab_auth_pid,1 AS __ab_auth_tenant,'east' AS area, "
                        + "(i%80)::text AS code,'Store' AS label FROM generate_series(1,400) i";
        var plan = plan("store");
        var rows = execute(plan, sql);
        assertEquals(21, rows.size());
        assertTrue(plan.accept(rows));
        assertEquals(21, rows.stream().map(r -> r.get("code")).distinct().count());
        var conflict = plan("");
        assertFalse(
                conflict.accept(
                        execute(
                                conflict,
                                sql.replace(
                                        "'Store'",
                                        "CASE WHEN i=79 THEN 'Other' ELSE 'Store' END"))));
        var empty = plan("%_");
        var none = execute(empty, sql);
        assertTrue(empty.accept(none));
        assertTrue(none.isEmpty());
    }

    @Test
    @EnabledIfEnvironmentVariable(
            named = "REPORT_RUNTIME_TEST_URL",
            matches = "jdbc:postgresql://localhost:[0-9]+/rpt_[a-z0-9_]+")
    void directoryUsesBoundSearchAndPinsBeyondTheThousandthNode() {
        String sql =
                "SELECT i::text AS __ab_auth_pid,1 AS __ab_auth_tenant, 'West"
                        + " '||lpad(i::text,4,'0') AS org_dept_name, CASE WHEN i>0 THEN '0' END AS"
                        + " org_dept_parent_id FROM generate_series(0,1021) i";
        var plan =
                new PhysicalWindow(
                        new PhysicalWindow.Directory(false, "west", 50, List.of("2", "0")));
        var rows = execute(plan, sql);
        assertEquals(22, rows.size());
        assertTrue(plan.accept(rows));
        assertFalse(plan.onPage("2"));
        assertTrue(plan.onPage("1001"));
        assertEquals(
                21,
                rows.stream()
                        .filter(row -> plan.onPage((String) row.get("__ab_auth_pid")))
                        .count());
        assertTrue(rows.stream().noneMatch(row -> row.containsKey("__ab_hit")));
        assertFalse(rows.stream().anyMatch(r -> r.get("__ab_auth_pid").equals("0")));
        var next =
                new PhysicalWindow(
                        new PhysicalWindow.Directory(
                                false, "west", 1, List.of(), "West 1020", "1020"));
        assertEquals(
                List.of("1021"),
                execute(next, sql).stream().map(r -> r.get("__ab_auth_pid")).toList());
        var filter =
                new PhysicalWindow(
                        new PhysicalWindow.Directory(true, "West 1021", 0, List.of("2")));
        assertEquals(
                Set.of("2", "1021"),
                execute(filter, sql).stream()
                        .map(r -> r.get("__ab_auth_pid"))
                        .collect(java.util.stream.Collectors.toSet()));
    }
}

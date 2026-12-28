package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.dataset.*;
import com.auraboot.framework.bi.report.dataset.PreparationExchange.*;
import com.auraboot.framework.bi.report.runtime.PreparationQueue.Scope;
import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.*;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

@EnabledIfEnvironmentVariable(
        named = "REPORT_RUNTIME_TEST_URL",
        matches = "jdbc:postgresql://localhost:[0-9]+/rpt_[a-z0-9_]+")
class PreparationQueueTest {
    private final String schema = "prep_" + UUID.randomUUID().toString().replace("-", "");
    private final ObjectMapper json = new ObjectMapper();
    private final Scope user = new Scope(1, 2, 3, "scope");
    private JdbcTemplate db, admin;
    private PreparationQueue a, b;
    private RunSecurity security;

    private static DriverManagerDataSource connection(String url) {
        var ds = new DriverManagerDataSource(url);
        String user = System.getenv("REPORT_RUNTIME_TEST_USER");
        if (user != null) {
            ds.setUsername(user);
            ds.setPassword(System.getenv("REPORT_RUNTIME_TEST_PASSWORD"));
        }
        return ds;
    }

    @Test
    void idleProbeObservesCommittedWorkAndExpiredLeasesAcrossNodes() throws Exception {
        assertFalse(a.hasWork());
        b.enqueue(user, List.of(task(2)));
        assertTrue(a.hasWork());
        assertNotNull(a.claim());
        assertFalse(b.hasWork());
        db.update("update ab_report_exchange set lease_until=now()-interval '1 second'");
        assertTrue(b.hasWork());
        db.update("update ab_report_exchange set expires_at=now()-interval '1 second'");
        assertFalse(a.hasWork());
        db.update("update ab_report_exchange set attempt=3");
        assertTrue(a.hasWork());
        assertNull(b.claim());
        assertFalse(a.hasWork());
    }

    @BeforeEach
    void init() throws Exception {
        String url = System.getenv("REPORT_RUNTIME_TEST_URL");
        admin = new JdbcTemplate(connection(url));
        admin.execute("create schema " + schema);
        var ds = connection(url + "?currentSchema=" + schema);
        db = new JdbcTemplate(ds);
        try (var in =
                getClass()
                        .getResourceAsStream(
                                "/db/migration/core/V20261217190000__report_preparation.sql")) {
            db.execute(new String(in.readAllBytes(), StandardCharsets.UTF_8));
        }
        var crypto = new FieldEncryptionService();
        ReflectionTestUtils.setField(
                crypto, "base64Key", Base64.getEncoder().encodeToString(new byte[32]));
        crypto.init();
        security = new RunSecurity(db, null, crypto, json);
        a = new PreparationQueue(db, security, new DataSourceTransactionManager(ds));
        b = new PreparationQueue(db, security, new DataSourceTransactionManager(ds));
    }

    @Test
    void onlyOwnerCanRemoveFailedPartitions() throws Exception {
        var stats = new ReportStatistics(db);
        a.enqueue(user, List.of(task(3)));
        var id = a.claim().id();
        for (long[] identity :
                List.of(
                        new long[] {1, 3, 2},
                        new long[] {2, 3, 2},
                        new long[] {1, 4, 2},
                        new long[] {1, 3, 4},
                        new long[] {1, 3, 2})) {
            MetaContext.runWithSnapshot(
                    new MetaContext.Snapshot(
                            identity[0],
                            identity[1],
                            "member",
                            "member",
                            java.util.Set.of(),
                            1L,
                            identity[2],
                            null,
                            null),
                    () -> {
                        if (identity[0] == 1
                                && identity[1] == 3
                                && identity[2] == 2
                                && db.queryForObject(
                                                "select state from ab_report_exchange",
                                                String.class)
                                        .equals("FAILED")) {
                            assertTrue(stats.discardFailure(id));
                        } else
                            assertThrows(RunProtocol.Problem.class, () -> stats.discardFailure(id));
                    });
            db.update("update ab_report_exchange set state='FAILED'");
        }
        assertEquals(
                0, db.queryForObject("select count(*) from ab_report_exchange", Integer.class));
    }

    @AfterEach
    void cleanup() {
        if (a != null) a.close();
        if (b != null) b.close();
        admin.execute("drop schema " + schema + " cascade");
    }

    Task task(int n) throws Exception {
        var input =
                new Wire(
                        List.of(json.readTree("{\"id\":\"key\",\"type\":\"integer\"}")),
                        List.of("key"),
                        List.of(List.of(String.valueOf(n))),
                        Map.of());
        return new Task(
                input,
                Map.of(),
                List.of(
                        json.readTree(
                                "{\"kind\":\"sort\",\"direction\":\"asc\",\"field\":\"key\"}")),
                json.createObjectNode(),
                true);
    }

    @Test
    void twoNodesFenceExpiredAttemptAndReuseCommittedCheckpoint() throws Exception {
        var task = task(10001);
        var keys = a.enqueue(user, List.of(task));
        assertFalse(keys.getFirst().hit());
        var stale = a.claim();
        assertNull(b.claim());
        assertTrue(stale.payload().startsWith("ENC:"));
        db.update("update ab_report_exchange set lease_until=now()-interval '1 second'");
        var next = b.claim();
        assertEquals(stale.id(), next.id());
        assertEquals(2, next.attempt());
        assertFalse(a.finish(stale, "stale", null));
        b.process(next);
        var receipt =
                a.await(user, keys, System.nanoTime() + TimeUnit.SECONDS.toNanos(5)).getFirst();
        assertEquals(task.input(), receipt.page().table());
        assertEquals(2, receipt.attempts());
        assertTrue(b.enqueue(user, List.of(task)).getFirst().hit());
        assertFalse(b.enqueue(new Scope(1, 2, 4, "scope"), List.of(task)).getFirst().hit());
        assertFalse(b.enqueue(user, List.of(task(10002))).getFirst().hit());
        assertFalse(b.enqueue(new Scope(1, 2, 3, "revised"), List.of(task)).getFirst().hit());
        db.update("update ab_report_exchange set checkpoint='corrupt' where state='DONE'");
        assertThrows(
                RunProtocol.Problem.class,
                () -> a.await(user, keys, System.nanoTime() + TimeUnit.SECONDS.toNanos(2)));
    }

    @Test
    void clusterLimitsAndTenantFairness() throws Exception {
        a.enqueue(user, List.of(task(1), task(2), task(3)));
        var first = a.claim();
        var second = b.claim();
        assertNotEquals(first.id(), second.id());
        assertNull(a.claim());
        for (int i = 2; i <= 6; i++) b.enqueue(new Scope(i, 2, 3, "scope"), List.of(task(i)));
        var tenants = new HashSet<Long>();
        for (int i = 0; i < 4; i++) tenants.add(b.claim().tenant());
        assertEquals(4, tenants.size());
        assertFalse(tenants.contains(1L));
        assertNull(a.claim());
    }

    @Test
    void transientFailureIsBounded() throws Exception {
        var keys = a.enqueue(user, List.of(task(3)));
        for (int i = 1; i <= 3; i++) {
            var c = a.claim();
            assertEquals(i, c.attempt());
            assertTrue(a.finish(c, null, null));
        }
        assertNull(a.claim());
        assertEquals(
                "PREP_RETRIES",
                assertThrows(
                                RunProtocol.Problem.class,
                                () ->
                                        b.await(
                                                user,
                                                keys,
                                                System.nanoTime() + TimeUnit.SECONDS.toNanos(2)))
                        .getMessage());
    }

    @Test
    void stableSqlOrderAndDedupeKeepTypedAggregateState() throws Exception {
        var fields =
                List.of(
                        json.readTree("{\"id\":\"id\",\"type\":\"integer\"}"),
                        json.readTree("{\"id\":\"k\",\"type\":\"string\"}"),
                        json.readTree("{\"id\":\"v\",\"type\":\"decimal\"}"));
        var input =
                new Wire(
                        fields,
                        List.of("id"),
                        List.of(
                                List.of("1", "A", "2"),
                                List.of("2", "A", "12"),
                                List.of("3", "B", "12"),
                                Arrays.asList("4", "C", null)),
                        Map.of(
                                "2",
                                Map.of(
                                        "v",
                                        new State(
                                                "avg",
                                                new BigDecimal("36"),
                                                new BigDecimal("3"),
                                                null,
                                                null))));
        var steps =
                List.of(
                        json.readTree("{\"kind\":\"sort\",\"field\":\"v\",\"direction\":\"desc\"}"),
                        json.readTree("{\"kind\":\"dedupe\",\"keys\":[\"k\"]}"));
        var p =
                PreparationExchange.run(
                        new Task(input, Map.of(), steps, json.createObjectNode(), true),
                        db,
                        security::encode);
        assertEquals(1, p.statements());
        assertEquals(2, p.operators());
        assertEquals(
                List.of("2", "3", "4"), p.table().rows().stream().map(List::getFirst).toList());
        assertEquals(input.states().get("2"), p.table().states().get("1"));
        assertEquals(
                Preparation.run(input.unpack(), Map.of(), steps, json.createObjectNode(), true)
                        .table(),
                p.table().unpack());
    }

    @Test
    void twoWorkersProcessDistinctPartitionsAndReplayInInputOrder() throws Exception {
        var inputs = List.of(task(8), task(7));
        var keys = a.enqueue(user, inputs);
        var gate = new CyclicBarrier(2);
        try (var workers = Executors.newFixedThreadPool(2)) {
            var futures =
                    List.of(a, b).stream()
                            .map(
                                    q ->
                                            workers.submit(
                                                    () -> {
                                                        var claim = q.claim();
                                                        gate.await(8, TimeUnit.SECONDS);
                                                        q.process(claim);
                                                        return claim.id();
                                                    }))
                            .toList();
            assertNotEquals(
                    futures.getFirst().get(15, TimeUnit.SECONDS),
                    futures.getLast().get(15, TimeUnit.SECONDS));
        }
        var results = b.await(user, keys, System.nanoTime() + TimeUnit.SECONDS.toNanos(5));
        assertNotEquals(results.getFirst().worker(), results.getLast().worker());
        assertEquals(
                inputs.stream().map(Task::input).toList(),
                results.stream().map(r -> r.page().table()).toList());
        assertTrue(a.enqueue(user, List.of(task(7))).getFirst().hit());
        db.update("update ab_report_exchange set expires_at=now()-interval '1 second'");
        a.expire();
        assertFalse(b.enqueue(user, List.of(task(7))).getFirst().hit());
    }

    @Test
    void jsonbReorderingDoesNotInvalidateIdenticalPartitions() throws Exception {
        assertEquals(
                a.canonical(json.readTree("{\"x\":2,\"nested\":{\"b\":2,\"a\":3}}")),
                b.canonical(json.readTree("{\"nested\":{\"a\":3,\"b\":2},\"x\":2}")));
        assertNotEquals(a.canonical(List.of("a", "b")), a.canonical(List.of("b", "a")));
    }

    @Test
    void filterOperandsAreDataAndNeverSql() throws Exception {
        String quote = "O'Neil";
        var field = json.createObjectNode().put("id", "name").put("type", "string");
        var wire =
                new Wire(
                        List.of(field),
                        List.of("name"),
                        List.of(List.of(quote), List.of("other")),
                        Map.of());
        var equals =
                json.createObjectNode()
                        .put("kind", "filter")
                        .put("field", "name")
                        .put("op", "eq")
                        .put("value", quote);
        var result =
                PreparationExchange.run(
                        new Task(wire, Map.of(), List.of(equals), json.createObjectNode(), true),
                        db,
                        security::encode);
        assertEquals(List.of(List.of(quote)), result.table().rows());
    }
}

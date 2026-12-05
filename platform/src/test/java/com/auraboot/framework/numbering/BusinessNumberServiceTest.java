package com.auraboot.framework.numbering;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;

import static org.junit.jupiter.api.Assertions.*;

class BusinessNumberServiceTest {
    private static final Instant BEFORE_MIDNIGHT = Instant.parse("2026-12-05T15:59:59Z");
    private static final Instant AFTER_MIDNIGHT = BEFORE_MIDNIGHT.plusSeconds(1);
    private static final Map<String, Object> RULE = Map.of(
            "prefix", "RFQ", "datePattern", "yyMMdd", "format", "{prefix}{date}{serial}",
            "zoneId", "Asia/Shanghai", "serialWidth", 4, "reset", "daily");

    @Test
    void serialWidthIsAMinimumAndDateAndPrefixCanBeReordered() {
        var config = new HashMap<>(RULE);
        config.put("prefix", "PO");
        config.put("datePattern", "dd-MM-yyyy");
        config.put("format", "{date}-{prefix}-{serial}");
        var rule = BusinessNumberRule.read("purchasing.po", config);
        assertEquals("06-12-2026-PO-0001", rule.render(rule.businessDate(AFTER_MIDNIGHT), 1));
        assertEquals("06-12-2026-PO-10000", rule.render(rule.businessDate(AFTER_MIDNIGHT), 10_000));
    }

    @Test
    void undeclaredSeriesAndRequestsOutsideAWriteTransactionAreRejected() {
        var numbers = new BusinessNumberService(new JdbcTemplate()).forCommand(Map.of("example.rfq", RULE));
        assertThrows(IllegalArgumentException.class, () -> numbers.next("example.po", BEFORE_MIDNIGHT));
        assertThrows(IllegalStateException.class, () -> numbers.next("example.rfq", BEFORE_MIDNIGHT));
    }

    /** Run against a disposable PostgreSQL database with the core migrations applied. */
    @Test
    @EnabledIfEnvironmentVariable(named = "BUSINESS_NUMBER_TEST_JDBC_URL", matches = ".+")
    void concurrentIssuanceDailyResetAndRollbackOnPostgres() throws Exception {
        var dataSource = new DriverManagerDataSource(System.getenv("BUSINESS_NUMBER_TEST_JDBC_URL"),
                System.getenv("BUSINESS_NUMBER_TEST_USER"), System.getenv("BUSINESS_NUMBER_TEST_PASSWORD"));
        var jdbc = new JdbcTemplate(dataSource);
        var tx = new TransactionTemplate(new DataSourceTransactionManager(dataSource));
        String series = "test." + UUID.randomUUID();
        var service = new BusinessNumberService(jdbc);
        var numbers = service.forCommand(Map.of(series, RULE));
        try {
            tx.executeWithoutResult(status -> {
                assertEquals("RFQ2612050001", numbers.next(series, BEFORE_MIDNIGHT));
                status.setRollbackOnly();
            });
            var sends = new ArrayList<Callable<String>>();
            for (int i = 0; i < 16; i++) {
                sends.add(() -> tx.execute(status -> numbers.next(series, BEFORE_MIDNIGHT)));
            }
            Set<String> issued = new HashSet<>();
            try (var executor = Executors.newFixedThreadPool(8)) {
                for (var send : executor.invokeAll(sends)) {
                    assertTrue(issued.add(send.get()));
                }
            }
            assertEquals(16, issued.size());
            assertTrue(issued.contains("RFQ2612050001"));
            assertTrue(issued.contains("RFQ2612050016"));
            assertEquals("RFQ2612060001", tx.execute(status -> numbers.next(series, AFTER_MIDNIGHT)));
        } finally {
            jdbc.update("DELETE FROM ab_business_number_counter WHERE series_key = ?", series);
        }
    }
}

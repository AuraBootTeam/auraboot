package com.auraboot.framework.numbering;

import com.auraboot.framework.plugin.extension.BusinessNumberAccessor;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
public class BusinessNumberService {
    private static final String NEXT = """
            INSERT INTO ab_business_number_counter AS counter (series_key, reset_period, period_start, last_number)
            VALUES (?, ?, ?, 1)
            ON CONFLICT (series_key, reset_period, period_start)
            DO UPDATE SET last_number = counter.last_number + 1
            RETURNING last_number
            """;

    private final JdbcTemplate jdbc;

    public BusinessNumberService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Bind a command to its server-declared series. A caller can request only those series. */
    public BusinessNumberAccessor forCommand(Object declaration) {
        if (!(declaration instanceof Map<?, ?> configured) || configured.isEmpty()) {
            throw new IllegalArgumentException("businessNumberRules must declare at least one series");
        }
        Map<String, BusinessNumberRule> rules = new HashMap<>();
        configured.forEach((key, value) -> {
            if (!(key instanceof String series) || !series.matches("[a-z][a-z0-9._-]{0,95}")) {
                throw new IllegalArgumentException("Invalid business number series");
            }
            rules.put(series, BusinessNumberRule.read(series, value));
        });
        return (series, occurredAt) -> {
            BusinessNumberRule rule = rules.get(series);
            if (rule == null) {
                throw new IllegalArgumentException("Business number series is not declared by this command");
            }
            return next(series, rule, Objects.requireNonNull(occurredAt));
        };
    }

    private String next(String series, BusinessNumberRule rule, Instant occurredAt) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isCurrentTransactionReadOnly()
                || !TransactionSynchronizationManager.hasResource(jdbc.getDataSource())) {
            throw new IllegalStateException("Business numbering requires a write transaction on the platform database");
        }
        LocalDate day = rule.businessDate(occurredAt);
        Long number = jdbc.queryForObject(NEXT, Long.class, series, rule.reset().name(), rule.reset().periodStart(day));
        return rule.render(day, Objects.requireNonNull(number));
    }
}

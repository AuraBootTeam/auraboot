package com.auraboot.framework.agent.provider;

import static com.auraboot.framework.application.tenant.MetaContext.*;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.util.*;

/**
 * Incremental reduction over fresh authorized child projections. Never skip authorization or
 * visibility reads. An eviction or a second worker simply causes a full reduction.
 */
final class DeadlineIndex {
    record Key(Long tenant, Long member, Long user, Long environment, String watch) {}

    record Fact(String id, String parent, BigDecimal amount, LocalDate deadline) {}

    record Total(BigDecimal amount, LocalDate deadline) {
        Total add(Fact f) {
            return new Total(
                    amount.add(f.amount()),
                    f.deadline() != null && (deadline == null || f.deadline().isAfter(deadline))
                            ? f.deadline()
                            : deadline);
        }
    }

    record Frame(Map<String, Fact> rows, Map<String, Total> totals, Set<String> affected) {}

    private static final Cache<Key, Frame> CACHE =
            Caffeine.newBuilder().maximumSize(256).expireAfterWrite(Duration.ofHours(3)).build();

    private DeadlineIndex() {}

    static Frame apply(String watch, List<Fact> rows, boolean force) {
        if (watch == null) return reduce(null, rows);
        Key key =
                new Key(
                        getCurrentTenantId(),
                        getCurrentMemberId(),
                        getCurrentUserId(),
                        getCurrentEnvironmentId(),
                        watch);
        Frame next = reduce(force ? null : CACHE.getIfPresent(key), rows);
        CACHE.put(key, next);
        return next;
    }

    static Frame reduce(Frame previous, List<Fact> input) {
        var rows = new HashMap<String, Fact>();
        var affected = new HashSet<String>();
        var totals = new HashMap<String, Total>();
        if (previous != null) totals.putAll(previous.totals());
        for (var row : input) {
            if (rows.putIfAbsent(row.id(), row) != null) throw RelatedRecordQuery.unavailable();
            if (previous == null || !row.equals(previous.rows().get(row.id())))
                affected.add(row.parent());
        }
        if (previous != null)
            for (var old : previous.rows().values())
                if (!old.equals(rows.get(old.id()))) affected.add(old.parent());
        affected.forEach(totals::remove);
        for (var row : input)
            if (affected.contains(row.parent()))
                totals.compute(
                        row.parent(),
                        (id, total) ->
                                (total == null ? new Total(BigDecimal.ZERO, null) : total)
                                        .add(row));
        return new Frame(Map.copyOf(rows), Map.copyOf(totals), Set.copyOf(affected));
    }
}

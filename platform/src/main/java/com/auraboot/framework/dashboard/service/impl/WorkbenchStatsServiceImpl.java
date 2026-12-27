package com.auraboot.framework.dashboard.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.StatusConstants;
import com.auraboot.framework.dashboard.dto.WorkbenchStatsDTO;
import com.auraboot.framework.dashboard.dto.WorkbenchStatsDTO.StatItem;
import com.auraboot.framework.dashboard.service.WorkbenchStatsService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Core-only workbench statistics. Product statistics are contributed by product packages. */
@Slf4j
@Service
@RequiredArgsConstructor
public class WorkbenchStatsServiceImpl implements WorkbenchStatsService {
    private static final String KEY_INBOX_PENDING = "inbox_pending";
    private static final String KEY_INBOX_URGENT = "inbox_urgent";
    private static final List<String> DEFAULT_KEYS = List.of(KEY_INBOX_PENDING, KEY_INBOX_URGENT);
    private static final String FORMAT_NUMBER = "number";
    private final JdbcTemplate jdbcTemplate;

    @Override
    public WorkbenchStatsDTO getStats(List<String> keys) {
        return aggregate(keys, false).statistics();
    }

    @Override
    public HomeCounts homeCounts() {
        return aggregate(DEFAULT_KEYS, true);
    }

    private HomeCounts aggregate(List<String> keys, boolean badge) {
        List<String> requested = keys == null || keys.isEmpty() ? DEFAULT_KEYS : keys;
        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();
        Map<String, StatItem> stats = new LinkedHashMap<>();
        if (!requested.contains(KEY_INBOX_PENDING) && !requested.contains(KEY_INBOX_URGENT)) {
            return new HomeCounts(0, WorkbenchStatsDTO.builder().stats(stats).build());
        }
        // One pass over pending items. Date buckets use the same database date and
        // timezone as the old series. Older items still contribute to both totals.
        String totals = """
                SELECT COUNT(*) AS pending,
                       COUNT(*) FILTER (WHERE priority IN ('urgent', 'high')) AS urgent
                """;
        if (badge) {
            totals += ", COUNT(*) FILTER (WHERE (expires_at IS NULL OR expires_at>clock_timestamp()) AND "
                    + com.auraboot.framework.inbox.mapper.InboxItemMapper.ACTIVE_ACK + ") AS visible_pending";
        }
        String source = " FROM ab_inbox_item WHERE status = ? AND user_id = ? AND tenant_id = ?";
        String buckets = requested.contains(KEY_INBOX_PENDING) ? java.util.stream.IntStream.range(0, 7)
                .mapToObj(i -> ", COUNT(*) FILTER (WHERE DATE(created_at) = CURRENT_DATE - " + (6-i) + ") AS day" + i)
                .collect(java.util.stream.Collectors.joining()) : "";
        Map<String, Object> counts;
        try {
            counts = jdbcTemplate.queryForMap(totals + buckets + source, StatusConstants.PENDING, userId, tenantId);
        } catch (org.springframework.jdbc.BadSqlGrammarException error) {
            if (buckets.isEmpty()) throw error;
            counts = jdbcTemplate.queryForMap(totals + source, StatusConstants.PENDING, userId, tenantId);
        }
        for (String key : requested) {
            if (stats.containsKey(key)) continue;
            StatItem item = switch (key) {
                case KEY_INBOX_PENDING -> pending(counts, ((Number) counts.get("pending")).longValue());
                case KEY_INBOX_URGENT -> urgent(((Number) counts.get("urgent")).longValue());
                default -> null;
            };
            if (item != null) stats.put(key, item);
        }
        int visible = badge ? ((Number) counts.get("visible_pending")).intValue() : 0;
        return new HomeCounts(visible, WorkbenchStatsDTO.builder().stats(stats).build());
    }

    private StatItem pending(Map<String, Object> counts, long value) {
        return StatItem.builder().value(value).label("workbench.stats.inbox_pending")
                .format(FORMAT_NUMBER).series(pendingSeries(counts)).build();
    }

    private StatItem urgent(long value) {
        return StatItem.builder().value(value).label("workbench.stats.inbox_urgent")
                .format(FORMAT_NUMBER).build();
    }

    private WorkbenchStatsDTO.Series pendingSeries(Map<String, Object> counts) {
        var points = new ArrayList<Number>(7);
        for (int i = 0; i < 7; i++) {
            if (!(counts.get("day" + i) instanceof Number point)) return null;
            points.add(point.longValue());
        }
        return WorkbenchStatsDTO.Series.builder().period("day").points(points).build();
    }
}

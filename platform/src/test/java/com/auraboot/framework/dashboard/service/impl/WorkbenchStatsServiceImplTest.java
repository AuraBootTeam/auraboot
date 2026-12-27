package com.auraboot.framework.dashboard.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.dashboard.dto.WorkbenchStatsDTO;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class WorkbenchStatsServiceImplTest {
    @Mock private JdbcTemplate jdbcTemplate;
    private WorkbenchStatsServiceImpl service;

    @BeforeEach void setUp() {
        service = new WorkbenchStatsServiceImpl(jdbcTemplate);
        MetaContext.setContext(10L, 1L, "u-1", "user");
    }

    @AfterEach void tearDown() { MetaContext.clear(); }

    @Test void defaultsContainOnlyCoreInboxStatistics() {
        when(jdbcTemplate.queryForMap(anyString(), any(), any(), any())).thenReturn(java.util.Map.of("pending", 3L, "urgent", 2L));
        WorkbenchStatsDTO result = service.getStats(null);
        assertThat(result.getStats().get("inbox_urgent").getValue()).isEqualTo(2L);
        org.mockito.Mockito.verify(jdbcTemplate).queryForMap(anyString(), eq("pending"), eq(1L), eq(10L));
        assertThat(result.getStats()).containsOnlyKeys("inbox_pending", "inbox_urgent");
    }

    @Test void requestedInboxCountIsReturned() {
        when(jdbcTemplate.queryForMap(anyString(), any(), any(), any())).thenReturn(java.util.Map.of("pending", 7L, "urgent", 2L));
        assertThat(service.getStats(List.of("inbox_pending")).getStats().get("inbox_pending").getValue())
                .isEqualTo(7L);
    }

    @Test void unknownProductOrCustomKeyIsNotFabricatedByCore() {
        assertThat(service.getStats(List.of("product_specific_stat")).getStats()).isEmpty();
    }

    @Test void sevenOrderedBucketsAndBothTotalsUseOneStatement() {
        var row = new java.util.HashMap<String, Object>();
        row.put("pending", 40L);
        row.put("urgent", 2L);
        for (int i = 0; i < 7; i++) row.put("day" + i, i);
        when(jdbcTemplate.queryForMap(anyString(), any(), any(), any())).thenReturn(row);
        var stats = service.getStats(null).getStats();
        assertThat(stats.get("inbox_pending").getSeries().getPoints())
                .containsExactly(0L, 1L, 2L, 3L, 4L, 5L, 6L);
        assertThat(stats.get("inbox_pending").getValue()).isEqualTo(40L);
        org.mockito.Mockito.verify(jdbcTemplate).queryForMap(anyString(), eq("pending"), eq(1L), eq(10L));
        org.mockito.Mockito.verifyNoMoreInteractions(jdbcTemplate);
    }

    @Test void optionalSeriesFailsSoft() {
        when(jdbcTemplate.queryForMap(anyString(), any(), any(), any()))
                .thenThrow(new org.springframework.jdbc.BadSqlGrammarException("series", "query", new java.sql.SQLException()))
                .thenReturn(java.util.Map.of("pending", 1L, "urgent", 2L));
        assertThat(service.getStats(List.of("inbox_pending")).getStats().get("inbox_pending").getSeries())
                .isNull();
    }

    @Test void homeKeepsVisibilitySeparateFromRawStatsInOneRead() {
        when(jdbcTemplate.queryForMap(anyString(), any(), any(), any())).thenReturn(
                java.util.Map.of("visible_pending", 3L, "pending", 7L, "urgent", 2L));
        var counts = service.homeCounts();
        assertThat(counts.visiblePending()).isEqualTo(3);
        assertThat(counts.statistics().getStats().get("inbox_pending").getValue()).isEqualTo(7L);
        var sql = org.mockito.ArgumentCaptor.forClass(String.class);
        org.mockito.Mockito.verify(jdbcTemplate).queryForMap(sql.capture(), eq("pending"), eq(1L), eq(10L));
        assertThat(sql.getValue()).contains("expires_at>clock_timestamp()",
                com.auraboot.framework.inbox.mapper.InboxItemMapper.ACTIVE_ACK, "AS visible_pending");
    }
}

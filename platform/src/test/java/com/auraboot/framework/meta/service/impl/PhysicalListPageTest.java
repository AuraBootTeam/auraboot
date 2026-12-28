package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.QueryBuilderService.QueryType;
import com.auraboot.framework.meta.service.impl.QueryBuilderServiceImpl.QueryBuilderImpl;
import java.util.*;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class PhysicalListPageTest {
    private final DynamicDataMapper mapper = mock(DynamicDataMapper.class);
    private final QueryBuilderImpl query = new QueryBuilderImpl("mt_orders", QueryType.SELECT);

    private PhysicalListPage page(int start, String term) {
        query.addOrderBy("updated_at", "DESC").addOrderBy("pid", "ASC").setLimit(20).setOffset(start);
        return PhysicalListPage.fetch(mapper, query, query.getSql(), query.getParameterMap(), start, 20, term);
    }

    @Test void partialLastPageInvertsBothKeysAndRestoresClientOrder() {
        query.addCondition("tenant_id", "EQ", 8L);
        query.addRawCondition("AND created_by = 17");
        when(mapper.countByQuery(contains("tenant_id = #{params.param0} and created_by = 17"),
                eq(Map.of("param0", 8L)))).thenReturn(100002L);
        when(mapper.selectByQuery(contains("created_by = 17 ORDER BY updated_at ASC, pid DESC LIMIT 2 OFFSET 0"),
                eq(Map.of("param0", 8L)))).thenReturn(List.of(Map.of("pid","b"), Map.of("pid","a")));
        var page = page(100000, null);
        assertThat(page.rows()).extracting(row -> row.get("pid")).containsExactly("a", "b");
        assertThat(page.total()).isEqualTo(100002L);
    }

    @Test void overrunOnlyCountsAndMiddlePageUsesTenantScopedKeys() {
        query.addCondition("tenant_id", "EQ", 8L);
        when(mapper.countByQuery(anyString(), anyMap())).thenReturn(100000L);
        assertThat(page(100000, null).rows()).isEmpty();
        verify(mapper, never()).selectByQuery(anyString(), anyMap());
        assertThat(query.offsetSql(20, 49980, true))
                .contains("WHERE tenant_id = #{params.param0} AND pid IN (SELECT pid FROM mt_orders WHERE tenant_id = #{params.param0}")
                .contains("LIMIT 20 OFFSET 49980");
        query.addRawCondition("AND project = 7");
        assertThat(query.offsetSql(20, 49980, true)).contains("project = 7").doesNotContain("pid IN");
    }

    @Test void probeRemovesPrivateColumnAndDoesNotReportACappedCount() {
        query.setSelectFields(List.of("pid", "updated_at"));
        var row = new HashMap<String, Object>(Map.of("pid","a", PhysicalListPage.MATCHES, 1025L));
        when(mapper.selectByQuery(contains("1024 FOLLOWING"), anyMap())).thenReturn(List.of(row));
        var page = page(0, "中文");
        assertThat(page.total()).isNull();
        assertThat(page.rows().getFirst()).containsOnlyKeys("pid");
    }

    @Test void exactAtBoundaryAndCountUsesOriginalEscapedPatternAndScope() {
        query.setSelectFields(List.of("pid", "updated_at"));
        query.addCondition("tenant_id", "EQ", 8L);
        query.planKeywordForExecution();
        query.addKeywordCondition(List.of("title"), "%中%");
        query.addRawCondition("AND owner_id = 7");
        var row = new HashMap<String, Object>(Map.of("pid","a", PhysicalListPage.MATCHES, 1024L));
        when(mapper.selectByQuery(contains("1024 FOLLOWING"), anyMap())).thenReturn(List.of(row));
        assertThat(page(0, "中").total()).isEqualTo(1024L);
        assertThat(query.exactCountSql()).contains("tenant_id = #{params.param0}", "title ILIKE #{params.param1,typeHandler=", "owner_id = 7")
                .doesNotContain("ORDER BY", "LIMIT", "OFFSET");
        assertThat(query.getParameterMap()).containsEntry("param1", "%中%");
    }

    @Test void anotherSnapshotRecountsAndCanTurnAnOverrunIntoALastPage() {
        query.addCondition("tenant_id", "EQ", 8L);
        when(mapper.countByQuery(anyString(), anyMap())).thenReturn(5000L, 5001L);
        when(mapper.selectByQuery(contains("LIMIT 1 OFFSET 0"), anyMap()))
                .thenReturn(List.of(Map.of("pid", "new")));
        assertThat(page(5000, null).rows()).isEmpty();
        var next = PhysicalListPage.fetch(mapper, query, query.getSql(), query.getParameterMap(), 5000, 20, null);
        assertThat(next.total()).isEqualTo(5001L);
        assertThat(next.rows()).extracting(row -> row.get("pid")).containsExactly("new");
        verify(mapper, times(2)).countByQuery(anyString(), anyMap());
    }

    @Test void selectiveAsciiAndCustomSortDoNotForceWindowOrReverse() {
        query.addOrderBy("price", "ASC");
        page(90000, "PERF");
        verify(mapper).selectByQuery(eq(query.getSql()), anyMap());
        verifyNoMoreInteractions(mapper);
    }
}

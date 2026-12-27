package com.auraboot.framework.meta.service.impl;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.mockito.Mockito.*;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class FieldUsageRefreshTest {
    @Test void oneStatementPerTenantAndFailureDoesNotSkipNextTenant() {
        var jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForList(anyString(), eq(Long.class))).thenReturn(List.of(1L,2L));
        when(jdbc.update(eq(FieldUsageRefresh.REFRESH),eq(1L),eq(1L),eq(1L),eq(1L),anyString()))
                .thenThrow(new IllegalStateException());
        assertThatThrownBy(new FieldUsageRefresh(jdbc)::refreshActiveTenants)
                .hasMessageContaining("1 tenants");
        verify(jdbc).update(eq(FieldUsageRefresh.REFRESH),eq(2L),eq(2L),eq(2L),eq(2L),anyString());
        verify(jdbc).queryForList(anyString(),eq(Long.class));
        verify(jdbc).update(eq(FieldUsageRefresh.REFRESH),eq(1L),eq(1L),eq(1L),eq(1L),anyString());
        verifyNoMoreInteractions(jdbc);
    }
}

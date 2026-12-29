package com.auraboot.framework.meta.controller;

import com.auraboot.framework.meta.dto.NamedQueryTestRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.service.NamedQueryService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DataSourcePickerTest {
    @Mock NamedQueryService queries;
    @InjectMocks DataSourceController controller;

    @Test
    void bindsKeywordAndColumnFilterWithoutLeakingMappingOptions() {
        when(queries.executeQuery(eq("orders"), any())).thenReturn(PaginationResult.empty(1, 5));
        controller.list("nq:orders", null, Map.of(
                "keyword", "Orion", "searchField", "title", "maxItems", "5",
                "valueField", "pid", "labelField", "title", "region", "East"));
        var captor = ArgumentCaptor.forClass(NamedQueryTestRequest.class);
        verify(queries).executeQuery(eq("orders"), captor.capture());
        var request = captor.getValue();
        assertThat(request.getParameters()).isEqualTo(Map.of("keyword", "Orion", "region", "East"));
        assertThat(request.getWhereConditions().get(0).get("value").asText()).isEqualTo("Orion");
        assertThat(request.getSize()).isEqualTo(5);
    }
}

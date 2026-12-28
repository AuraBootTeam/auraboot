package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.contribution.*;
import com.auraboot.framework.meta.dto.PageSchemaDTO;
import com.auraboot.framework.meta.service.PageSchemaService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import java.sql.ResultSet;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class RuntimePageDefinitionsTest {
    @Test
    void isolatesCallerEditsEnvironmentAndPublication() throws Exception {
        var rs = mock(ResultSet.class);
        var pages = mock(PageSchemaService.class);
        ObjectProvider<PageSchemaContributionProvider> providers = mock(ObjectProvider.class);
        when(providers.getIfAvailable()).thenReturn(mock(PersistedPageSchemaContributionProvider.class));
        when(pages.findByPageKey("list")).thenAnswer(call -> new PageSchemaDTO());
        var service = new RuntimePageDefinitions(pages, null, null, null, providers, new ObjectMapper(),
                mock(JdbcTemplate.class, call -> call.getArgument(1, RowMapper.class).mapRow(rs, 0)));
        MetaContext.setContext(8L, 42L, "user", "test");
        try {
            MetaContext.setEnvironmentId(3L);
            service.baseline("list").setName("localized");
            assertThat(service.baseline("list").getName()).isNull();
            verify(pages).findByPageKey("list");
            when(rs.getLong(2)).thenReturn(1L);
            service.baseline("list");
            MetaContext.setEnvironmentId(4L);
            service.baseline("list");
            verify(pages, times(3)).findByPageKey("list");
        } finally { MetaContext.clear(); }
    }
}

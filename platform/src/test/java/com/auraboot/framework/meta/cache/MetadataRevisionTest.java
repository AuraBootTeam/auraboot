package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class MetadataRevisionTest {
    private final MetadataRevisionMapper db = mock(MetadataRevisionMapper.class);
    private final MetadataRevision revisions = new MetadataRevision(db);

    @AfterEach void clear() {
        MetaContext.clear();
    }

    @Test void catalogScopeDoesNotSurviveFailureOrCrossTenantSwitch() {
        when(db.current(42L)).thenReturn(9L, 10L);
        when(db.current(73L)).thenReturn(9L);
        MetaContext.setContext(42L, 3L, "user", "test");
        assertThatThrownBy(() -> revisions.readCatalog(() -> {
            assertThat(revisions.suffix()).isEqualTo("42:v9");
            var previous = MetaContext.snapshot();
            try {
                MetaContext.clear();
                MetaContext.setContext(73L, 3L, "user", "test");
                assertThat(revisions.suffix()).isEqualTo("73:v9");
                assertThat(revisions.readCatalog(revisions::suffix)).isEqualTo("73:v9");
            } finally {
                MetaContext.clear();
                MetaContext.restore(previous);
            }
            assertThat(revisions.suffix()).isEqualTo("42:v9");
            throw new IllegalArgumentException("catalog failure");
        })).isInstanceOf(IllegalArgumentException.class);
        assertThat(revisions.suffix()).isEqualTo("42:v10");
        verify(db, times(2)).current(42L);
        verify(db, times(2)).current(73L);
    }

    @Test void manyLookupsUseOneRevisionAndNextCatalogSeesCommittedChange() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L)).thenReturn(4L, 11L);
        revisions.readCatalog(() -> {
            for (int i = 0; i < 1000; i++) assertThat(revisions.suffix()).isEqualTo("42:v4");
            return null;
        });
        assertThat(revisions.readCatalog(revisions::suffix)).isEqualTo("42:v11");
        verify(db, times(2)).current(42L);
    }
}

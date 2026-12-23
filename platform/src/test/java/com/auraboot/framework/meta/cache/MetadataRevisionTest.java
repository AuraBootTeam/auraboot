package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.cache.caffeine.CaffeineCacheManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class MetadataRevisionTest {
    private final MetadataRevisionMapper db = mock(MetadataRevisionMapper.class);
    private final CaffeineCacheManager caches = new CaffeineCacheManager("dictData", "modelFieldBindings", "other");
    private final MetadataRevision revisions = new MetadataRevision(db, caches);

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

    @Test void onlyRetireThePreviousTenantGenerationAfterCommit() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L)).thenReturn(9L, 10L, 11L);
        revisions.suffix();
        for (String region : caches.getCacheNames()) {
            var cache = caches.getCache(region);
            for (String key : java.util.List.of("42:v9:x", "42:v90:x", "43:v9:x", "42:x", "42:v11:x"))
                cache.put(key, "keep");
        }
        TransactionSynchronizationManager.initSynchronization();
        try {
            revisions.suffix();
            // Simulate rollback of v10 by dropping synchronizations without committing.
            TransactionSynchronizationManager.clearSynchronization();
            TransactionSynchronizationManager.initSynchronization();
            revisions.suffix();
            assertThat(caches.getCache("dictData").get("42:v9:x")).isNotNull();
            TransactionSynchronizationManager.getSynchronizations().forEach(s -> s.afterCommit());
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        assertThat(caches.getCache("other").get("42:v9:x")).isNotNull();
        for (String region : java.util.List.of("dictData", "modelFieldBindings")) {
            var cache = caches.getCache(region);
            assertThat(cache.get("42:v9:x")).isNull();
            for (String key : java.util.List.of("42:v90:x", "43:v9:x", "42:x", "42:v11:x"))
                assertThat(cache.get(key)).isNotNull();
        }
    }

    @Test void lateCommitCannotRetireAConcurrentReadersGeneration() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L)).thenReturn(1L, 2L, 3L, 4L);
        revisions.suffix();
        TransactionSynchronizationManager.initSynchronization();
        try {
            revisions.suffix();
            revisions.suffix();
            var callbacks = TransactionSynchronizationManager.getSynchronizations();
            callbacks.get(1).afterCommit();
            callbacks.get(0).afterCommit();
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        var cache = caches.getCache("dictData");
        cache.put("42:v3:x", "value");
        revisions.suffix();
        assertThat(cache.get("42:v3:x")).isNull();
    }
}

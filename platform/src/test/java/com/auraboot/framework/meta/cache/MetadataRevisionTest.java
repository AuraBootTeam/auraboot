package com.auraboot.framework.meta.cache;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper;
import com.auraboot.framework.meta.mapper.MetadataRevisionMapper.Entry;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.cache.caffeine.CaffeineCacheManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class MetadataRevisionTest {
    private final MetadataRevisionMapper db = mock(MetadataRevisionMapper.class);
    private final CaffeineCacheManager caches = new CaffeineCacheManager("catalogDictData", "modelFieldBindings", "other");
    private final MetadataRevision revisions = new MetadataRevision(db, caches);

    @AfterEach void clear() {
        MetaContext.clear();
    }

    @Test void catalogScopeDoesNotSurviveFailureOrCrossTenantSwitch() {
        when(db.catalog(42L)).thenReturn(List.of(new Entry("fields", 9)));
        when(db.current(42L, "fields")).thenReturn(10L);
        when(db.catalog(73L)).thenReturn(List.of(new Entry("fields", 9)));
        when(db.current(73L, "fields")).thenReturn(9L);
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
        verify(db).catalog(42L);
        verify(db).current(42L, "fields");
        verify(db).catalog(73L);
        verify(db).current(73L, "fields");
    }

    @Test void manyLookupsUseOneRevisionAndNextCatalogSeesCommittedChange() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.catalog(42L)).thenReturn(List.of(new Entry("fields", 4))).thenReturn(List.of(new Entry("fields", 11)));
        revisions.readCatalog(() -> {
            for (int i = 0; i < 1000; i++) assertThat(revisions.suffix()).isEqualTo("42:v4");
            return null;
        });
        assertThat(revisions.readCatalog(revisions::suffix)).isEqualTo("42:v11");
        verify(db, times(2)).catalog(42L);
        verifyNoMoreInteractions(db);
    }

    @Test void onlyRetireThePreviousTenantGenerationAfterCommit() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L, "fields")).thenReturn(9L, 10L, 11L);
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
            assertThat(caches.getCache("modelFieldBindings").get("42:v9:x")).isNotNull();
            TransactionSynchronizationManager.getSynchronizations().forEach(s -> s.afterCommit());
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        assertThat(caches.getCache("other").get("42:v9:x")).isNotNull();
        assertThat(caches.getCache("catalogDictData").get("42:v9:x")).isNotNull();
        var cache = caches.getCache("modelFieldBindings");
        assertThat(cache.get("42:v9:x")).isNull();
        for (String key : java.util.List.of("42:v90:x", "43:v9:x", "42:x", "42:v11:x"))
            assertThat(cache.get(key)).isNotNull();
    }

    @Test void lateCommitCannotRetireAConcurrentReadersGeneration() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L, "fields")).thenReturn(1L, 2L, 3L, 4L);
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
        var cache = caches.getCache("modelFieldBindings");
        cache.put("42:v3:x", "value");
        revisions.suffix();
        assertThat(cache.get("42:v3:x")).isNull();
    }

    @Test void changingOneItemSetKeepsFieldsVersionsAndOtherDictionaries() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.catalog(42L)).thenReturn(List.of()).thenReturn(List.of(new Entry("items:1", 8)));
        var dict = caches.getCache("catalogDictData");
        revisions.readCatalog(() -> {
            for (String key : List.of("current:size", "items:1", "items:10")) {
                dict.put(revisions.dictionaryKey(key), "old");
            }
            caches.getCache("modelFieldBindings").put(revisions.suffix() + ":m", "field");
            return null;
        });
        dict.put("43:v0:items:1", "other");
        assertThat(revisions.readCatalog(() -> revisions.dictionaryKey("items:1"))).isEqualTo("42:v8:items:1");
        assertThat(dict.get("42:v0:items:1")).isNull();
        for (String key : List.of("42:v0:items:10", "42:v0:current:size", "43:v0:items:1"))
            assertThat(dict.get(key)).isNotNull();
        assertThat(caches.getCache("modelFieldBindings").get("42:v0:m")).isNotNull();
        verify(db, times(2)).catalog(42L);
        verifyNoMoreInteractions(db);
    }

    @Test void pointReadUsesTheSameKeyAndRolledBackTokensDoNotRetireCommittedData() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L, "current:size")).thenReturn(4L, 9L);
        when(db.catalog(42L)).thenReturn(List.of(new Entry("current:size", 4)));
        var cache = caches.getCache("catalogDictData");
        String key = revisions.dictionaryKey("current:size");
        cache.put(key, "committed");
        TransactionSynchronizationManager.initSynchronization();
        try {
            assertThat(revisions.dictionaryKey("current:size")).isEqualTo("42:v9:current:size");
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        assertThat(revisions.readCatalog(() -> revisions.dictionaryKey("current:size"))).isEqualTo(key);
        assertThat(cache.get(key)).isNotNull();
    }
}

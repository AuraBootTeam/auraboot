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
        when(db.catalog(42L)).thenReturn(List.of(new Entry("model:x", 9)));
        when(db.current(42L, "model:x")).thenReturn(10L);
        when(db.catalog(73L)).thenReturn(List.of(new Entry("model:x", 9)));
        when(db.current(73L, "model:x")).thenReturn(9L);
        MetaContext.setContext(42L, 3L, "user", "test");
        assertThatThrownBy(() -> revisions.readCatalog(() -> {
            assertThat(revisions.modelKey("x")).isEqualTo("42:v9:model:x");
            var previous = MetaContext.snapshot();
            try {
                MetaContext.clear();
                MetaContext.setContext(73L, 3L, "user", "test");
                assertThat(revisions.modelKey("x")).isEqualTo("73:v9:model:x");
                assertThat(revisions.readCatalog(() -> revisions.modelKey("x"))).isEqualTo("73:v9:model:x");
            } finally {
                MetaContext.clear();
                MetaContext.restore(previous);
            }
            assertThat(revisions.modelKey("x")).isEqualTo("42:v9:model:x");
            throw new IllegalArgumentException("catalog failure");
        })).isInstanceOf(IllegalArgumentException.class);
        assertThat(revisions.modelKey("x")).isEqualTo("42:v10:model:x");
        verify(db).catalog(42L);
        verify(db).current(42L, "model:x");
        verify(db).catalog(73L);
        verify(db).current(73L, "model:x");
    }

    @Test void manyLookupsUseOneRevisionAndNextCatalogSeesCommittedChange() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.catalog(42L)).thenReturn(List.of(new Entry("model:x", 4))).thenReturn(List.of(new Entry("model:x", 11)));
        revisions.readCatalog(() -> {
            for (int i = 0; i < 1000; i++) assertThat(revisions.modelKey("x")).isEqualTo("42:v4:model:x");
            return null;
        });
        assertThat(revisions.readCatalog(() -> revisions.modelKey("x"))).isEqualTo("42:v11:model:x");
        verify(db, times(2)).catalog(42L);
        verifyNoMoreInteractions(db);
    }

    @Test void onlyRetireThePreviousTenantGenerationAfterCommit() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L, "model:x")).thenReturn(9L, 10L, 11L);
        revisions.modelKey("x");
        for (String region : caches.getCacheNames()) {
            var cache = caches.getCache(region);
            for (String key : java.util.List.of("42:v9:model:x", "42:v90:model:x", "43:v9:model:x", "42:x", "42:v11:model:x"))
                cache.put(key, "keep");
        }
        TransactionSynchronizationManager.initSynchronization();
        try {
            revisions.modelKey("x");
            // Simulate rollback of v10 by dropping synchronizations without committing.
            TransactionSynchronizationManager.clearSynchronization();
            TransactionSynchronizationManager.initSynchronization();
            revisions.modelKey("x");
            assertThat(caches.getCache("modelFieldBindings").get("42:v9:model:x")).isNotNull();
            TransactionSynchronizationManager.getSynchronizations().forEach(s -> s.afterCommit());
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        assertThat(caches.getCache("other").get("42:v9:model:x")).isNotNull();
        assertThat(caches.getCache("catalogDictData").get("42:v9:model:x")).isNotNull();
        var cache = caches.getCache("modelFieldBindings");
        assertThat(cache.get("42:v9:model:x")).isNull();
        for (String key : java.util.List.of("42:v90:model:x", "43:v9:model:x", "42:x", "42:v11:model:x"))
            assertThat(cache.get(key)).isNotNull();
    }

    @Test void lateCommitCannotRetireAConcurrentReadersGeneration() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L, "model:x")).thenReturn(1L, 2L, 3L, 4L);
        revisions.modelKey("x");
        TransactionSynchronizationManager.initSynchronization();
        try {
            revisions.modelKey("x");
            revisions.modelKey("x");
            var callbacks = TransactionSynchronizationManager.getSynchronizations();
            callbacks.get(1).afterCommit();
            callbacks.get(0).afterCommit();
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        var cache = caches.getCache("modelFieldBindings");
        cache.put("42:v3:model:x", "value");
        revisions.modelKey("x");
        assertThat(cache.get("42:v3:model:x")).isNull();
    }

    @Test void changingOneItemSetKeepsFieldsVersionsAndOtherDictionaries() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.catalog(42L)).thenReturn(List.of()).thenReturn(List.of(new Entry("items:1", 8)));
        var dict = caches.getCache("catalogDictData");
        revisions.readCatalog(() -> {
            for (String key : List.of("current:size", "items:1", "items:10")) {
                dict.put(revisions.scopedKey(key), "old");
            }
            caches.getCache("modelFieldBindings").put(revisions.modelKey("m"), "field");
            return null;
        });
        dict.put("43:v0:items:1", "other");
        assertThat(revisions.readCatalog(() -> revisions.scopedKey("items:1"))).isEqualTo("42:v8:items:1");
        assertThat(dict.get("42:v0:items:1")).isNull();
        for (String key : List.of("42:v0:items:10", "42:v0:current:size", "43:v0:items:1"))
            assertThat(dict.get(key)).isNotNull();
        assertThat(caches.getCache("modelFieldBindings").get("42:v0:model:m")).isNotNull();
        verify(db, times(2)).catalog(42L);
        verifyNoMoreInteractions(db);
    }

    @Test void pointReadUsesTheSameKeyAndRolledBackTokensDoNotRetireCommittedData() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.current(42L, "current:size")).thenReturn(4L, 9L);
        when(db.catalog(42L)).thenReturn(List.of(new Entry("current:size", 4)));
        var cache = caches.getCache("catalogDictData");
        String key = revisions.scopedKey("current:size");
        cache.put(key, "committed");
        TransactionSynchronizationManager.initSynchronization();
        try {
            assertThat(revisions.scopedKey("current:size")).isEqualTo("42:v9:current:size");
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        assertThat(revisions.readCatalog(() -> revisions.scopedKey("current:size"))).isEqualTo(key);
        assertThat(cache.get(key)).isNotNull();
    }

    @Test void sharedCacheReloadsOnlyMissingModelsIncludingEmptyBindings() {
        MetaContext.setContext(42L, 3L, "user", "test");
        when(db.catalog(42L)).thenReturn(List.of()).thenReturn(List.of(new Entry("model:a", 8)));
        var models = List.of("a", "b");
        revisions.readCatalog(() -> revisions.models(models, missing -> {
            assertThat(missing).containsExactlyInAnyOrder("a", "b");
            return java.util.Map.of("a", List.of(), "b", List.of());
        }));
        var result = revisions.readCatalog(() -> revisions.models(models, missing -> {
            assertThat(missing).containsExactly("a");
            return java.util.Map.of("a", List.of(new com.auraboot.framework.meta.dto.MetaFieldDTO()));
        }));
        assertThat(result.get("a")).hasSize(1);
        assertThat(result.get("b")).isEmpty();
        assertThat(caches.getCache("modelFieldBindings").get("42:v0:model:a")).isNull();
        assertThat(caches.getCache("modelFieldBindings").get("42:v0:model:b")).isNotNull();
        assertThatThrownBy(() -> revisions.models(models, missing -> java.util.Map.of()))
                .isInstanceOf(IllegalStateException.class);
    }
}

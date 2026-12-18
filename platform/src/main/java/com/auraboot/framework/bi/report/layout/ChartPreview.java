package com.auraboot.framework.bi.report.layout;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.dataset.ReportInstances.Cell;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.*;
import java.util.function.Supplier;

/** A preview continuation never bypasses the current authorized query or layout. */
public final class ChartPreview {
    @io.swagger.v3.oas.annotations.media.Schema(name = "ChartPreviewInstance")
    public record Instance(String cell, List<Object> row, List<Object> column, boolean reused) {}

    @io.swagger.v3.oas.annotations.media.Schema(name = "ChartPreviewStats")
    public record Stats(String run, int drawn, int reused, int removed, List<Instance> instances) {}

    record Raster(String png, List<GridArtwork.Hit> hits) {}

    record Owner(Long tenant, Long user, Long member, String code) {}

    private record Key(Owner owner, String run) {}

    private record Entry(String fingerprint, Raster raster) {}

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Cache<Key, Map<String, Entry>> CACHE =
            Caffeine.newBuilder()
                    .expireAfterWrite(Duration.ofMinutes(5))
                    .maximumWeight(32L * 1024 * 1024)
                    .weigher(
                            (Key key, Map<String, Entry> entries) ->
                                    (int)
                                            Math.min(
                                                    Integer.MAX_VALUE,
                                                    512L
                                                            + entries.values().stream()
                                                                    .mapToLong(
                                                                            e ->
                                                                                    512L
                                                                                            + 2L
                                                                                                    * e
                                                                                                            .raster
                                                                                                            .png
                                                                                                            .length()
                                                                                            + 48L
                                                                                                    * e
                                                                                                            .raster
                                                                                                            .hits
                                                                                                            .size())
                                                                    .sum()))
                    .build();
    private final Owner owner;
    private final String run;
    private final Map<String, Entry> prior;
    private final Map<String, Entry> next = new LinkedHashMap<>();
    private final List<Instance> instances = new ArrayList<>();
    private int reused;

    public static ChartPreview open(String code, String previous, String run) {
        return new ChartPreview(
                new Owner(
                        MetaContext.getCurrentTenantId(),
                        MetaContext.getCurrentUserId(),
                        MetaContext.getCurrentMemberId(),
                        code),
                previous,
                run);
    }

    ChartPreview(Owner owner, String previous, String run) {
        this.run = run == null ? UUID.randomUUID().toString() : run;
        this.owner = owner;
        PaperLayout.require(
                owner.tenant != null && owner.user != null && owner.member != null, "IDENTITY");
        var loaded = previous == null ? null : CACHE.getIfPresent(new Key(owner, previous));
        prior = loaded == null ? Map.of() : loaded;
    }

    private static String digest(Object input) {
        try {
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(JSON.writeValueAsBytes(input)));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    Raster render(Cell anchor, Object input, Supplier<Raster> paint) {
        String key = digest(GridArtwork.Source.of(anchor));
        String fingerprint = digest(input);
        var old = prior.get(key);
        boolean hit = old != null && old.fingerprint.equals(fingerprint);
        var entry = hit ? old : new Entry(fingerprint, paint.get());
        next.put(key, entry);
        if (hit) reused++;
        instances.add(new Instance(anchor.id(), anchor.row(), anchor.column(), hit));
        return entry.raster;
    }

    Stats finish() {
        if (next.isEmpty() && prior.isEmpty()) return null;

        CACHE.put(new Key(owner, run), Map.copyOf(next));
        int removed = (int) prior.keySet().stream().filter(k -> !next.containsKey(k)).count();
        return new Stats(run, instances.size() - reused, reused, removed, List.copyOf(instances));
    }
}

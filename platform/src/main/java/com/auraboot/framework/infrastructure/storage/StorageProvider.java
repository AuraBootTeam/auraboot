package com.auraboot.framework.infrastructure.storage;

import com.auraboot.framework.file.constant.StorageType;

import java.io.InputStream;
import java.time.Duration;

/**
 * SPI for pluggable storage backends.
 * Implementations are activated by configuration (e.g. {@code aura.storage.type=minio}).
 */
public interface StorageProvider {

    /** Which storage type this provider handles. */
    StorageType type();

    /**
     * Upload a file.
     *
     * @param key         object key (path within bucket / base dir)
     * @param input       file content stream
     * @param size        file size in bytes
     * @param contentType MIME type
     * @return the storage URL or path
     */
    String upload(String key, InputStream input, long size, String contentType);

    /** Stable, non-secret physical namespace identity for durable generated-original compensation.
     * Unqualified providers retain ordinary upload behavior but cannot receive installed originals.
     */
    default java.util.Optional<String> compensationNamespaceIdentity() { return java.util.Optional.empty(); }

    /** Delete only the private generated-original key in the exact qualified physical namespace. */
    default void deleteCompensatedOriginal(String key,String expectedNamespace) {
        throw new UnsupportedOperationException("Durable original cleanup is unavailable for this provider");
    }

    /** Download a file by key. */
    InputStream download(String key);

    /** Open a private download. Remote providers should resolve absence in the GET itself. */
    default java.util.Optional<InputStream> openIfPresent(String key) {
        return exists(key) ? java.util.Optional.of(download(key)) : java.util.Optional.empty();
    }

    /** Delete a file by key. */
    void delete(String key);

    /** Generate a pre-signed (temporary) download URL. */
    String getPresignedUrl(String key, Duration expiry);

    /** Check if a file exists. */
    boolean exists(String key);
}

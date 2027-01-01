package com.auraboot.framework.infrastructure.storage.minio;

import com.auraboot.framework.file.constant.StorageType;
import com.auraboot.framework.infrastructure.storage.StorageProperties;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import io.minio.*;
import io.minio.errors.*;
import io.minio.http.Method;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.Duration;
import java.util.concurrent.TimeUnit;

/**
 * MinIO implementation of {@link StorageProvider}.
 * <p>
 * Activated when {@code aura.storage.type=minio} is set in application properties.
 * Requires MinIO server accessible at the configured endpoint.
 * </p>
 *
 * <h3>Configuration example (application.yml):</h3>
 * <pre>
 * aura:
 *   storage:
 *     type: minio
 *     minio:
 *       endpoint: http://localhost:9000
 *       access-key: minioadmin
 *       secret-key: minioadmin
 *       bucket: aura-files
 * </pre>
 */
@Slf4j
@Component
@ConditionalOnProperty(name = "aura.storage.type", havingValue = "minio")
public class MinioStorageProvider implements StorageProvider, DisposableBean {

    private final MinioClient minioClient;
    private final String bucket;

    @Autowired
    public MinioStorageProvider(StorageProperties properties) {
        StorageProperties.Minio minioConfig = properties.getMinio();
        this.bucket = minioConfig.getBucket();

        this.minioClient = MinioClient.builder()
                .endpoint(minioConfig.getEndpoint())
                .credentials(minioConfig.getAccessKey(), minioConfig.getSecretKey())
                .build();

        try {
            ensureBucketExists();
        } catch (RuntimeException startupFailure) {
            // Spring does not destroy a bean whose constructor failed.
            try { minioClient.close(); }
            catch (Exception closeFailure) { startupFailure.addSuppressed(closeFailure); }
            throw startupFailure;
        }
        log.info("MinioStorageProvider initialized: endpoint={}, bucket={}",
                minioConfig.getEndpoint(), bucket);
    }

    /**
     * Package-private constructor for testing with a pre-built MinioClient.
     */
    MinioStorageProvider(MinioClient minioClient, String bucket) {
        this.minioClient = minioClient;
        this.bucket = bucket;
    }

    @Override
    public StorageType type() {
        return StorageType.MINIO;
    }

    @Override
    public String upload(String key, InputStream input, long size, String contentType) {
        try {
            minioClient.putObject(PutObjectArgs.builder()
                    .bucket(bucket)
                    .object(key)
                    .stream(input, size, -1)
                    .contentType(contentType)
                    .build());
            log.debug("File uploaded to MinIO (bytes={})", size);
            return key;
        } catch (Exception e) {
            throw new StorageException("Failed to upload file to MinIO: " + key, e);
        }
    }

    @Override
    public InputStream download(String key) {
        try {
            return minioClient.getObject(GetObjectArgs.builder()
                    .bucket(bucket)
                    .object(key)
                    .build());
        } catch (Exception e) {
            throw new StorageException("Failed to download file from MinIO: " + key, e);
        }
    }

    @Override
    public java.util.Optional<InputStream> openIfPresent(String key) {
        try {
            return java.util.Optional.of(download(key));
        } catch (StorageException failure) {
            if (failure.getCause() instanceof ErrorResponseException response && missingObject(response)) {
                return java.util.Optional.empty();
            }
            throw failure;
        }
    }

    private static boolean missingObject(ErrorResponseException response) {
        return response.errorResponse() != null && "NoSuchKey".equals(response.errorResponse().code());
    }

    @Override
    public void delete(String key) {
        try {
            minioClient.removeObject(RemoveObjectArgs.builder()
                    .bucket(bucket)
                    .object(key)
                    .build());
            log.debug("File deleted from MinIO: bucket={}, key={}", bucket, key);
        } catch (Exception e) {
            throw new StorageException("Failed to delete file from MinIO: " + key, e);
        }
    }

    @Override
    public String getPresignedUrl(String key, Duration expiry) {
        try {
            return minioClient.getPresignedObjectUrl(GetPresignedObjectUrlArgs.builder()
                    .method(Method.GET)
                    .bucket(bucket)
                    .object(key)
                    .expiry((int) expiry.getSeconds(), TimeUnit.SECONDS)
                    .build());
        } catch (Exception e) {
            throw new StorageException("Failed to generate pre-signed URL for: " + key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        try {
            minioClient.statObject(StatObjectArgs.builder()
                    .bucket(bucket)
                    .object(key)
                    .build());
            return true;
        } catch (ErrorResponseException e) {
            if (missingObject(e)) return false;
            throw new StorageException("Failed to check existence of: " + key, e);
        } catch (Exception e) {
            throw new StorageException("Failed to check existence of: " + key, e);
        }
    }

    @Override
    public void destroy() throws Exception {
        log.info("MinioStorageProvider shutting down (bucket={})", bucket);
        minioClient.close();
    }

    private void ensureBucketExists() {
        try {
            boolean found = minioClient.bucketExists(BucketExistsArgs.builder()
                    .bucket(bucket)
                    .build());
            if (!found) {
                minioClient.makeBucket(MakeBucketArgs.builder()
                        .bucket(bucket)
                        .build());
                log.info("Created MinIO bucket: {}", bucket);
            }
        } catch (Exception e) {
            throw new StorageException("Failed to ensure MinIO bucket exists: " + bucket, e);
        }
    }

    /**
     * Runtime exception for MinIO storage operations.
     */
    public static class StorageException extends RuntimeException {
        public StorageException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}

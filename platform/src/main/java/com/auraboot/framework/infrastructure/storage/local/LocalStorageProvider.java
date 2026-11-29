package com.auraboot.framework.infrastructure.storage.local;

import com.auraboot.framework.file.constant.StorageType;
import com.auraboot.framework.infrastructure.storage.StorageProperties;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import lombok.extern.slf4j.Slf4j;

import java.io.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Duration;

/**
 * Local filesystem storage provider.
 * Default fallback when no cloud provider is configured.
 */
@Slf4j
public class LocalStorageProvider implements StorageProvider {

    private final Path basePath;

    public LocalStorageProvider(StorageProperties properties) {
        this.basePath = Paths.get(properties.getLocal().getBasePath()).toAbsolutePath().normalize();
        log.info("LocalStorageProvider initialized: basePath={}", basePath);
    }

    @Override
    public StorageType type() {
        return StorageType.LOCAL;
    }

    @Override
    public java.util.Optional<String> compensationNamespaceIdentity() {
        try {
            if (Files.isSymbolicLink(basePath) || !Files.isDirectory(basePath, java.nio.file.LinkOption.NOFOLLOW_LINKS))
                return java.util.Optional.empty();
            Path physical = basePath.toRealPath();
            Object fileKey=Files.readAttributes(physical,java.nio.file.attribute.BasicFileAttributes.class,
                    java.nio.file.LinkOption.NOFOLLOW_LINKS).fileKey();
            if(fileKey==null)return java.util.Optional.empty();
            String identity="local-originals.v1\0"+physical+"\0"+fileKey;
            return java.util.Optional.of(java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256")
                    .digest(identity.getBytes(java.nio.charset.StandardCharsets.UTF_8))));
        } catch (IOException failure) {
            throw new UncheckedIOException("Cannot verify original storage namespace", failure);
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    @Override
    public void deleteCompensatedOriginal(String key,String expectedNamespace) {
        if(key==null || !key.matches("installed-original-[0-7][0-9A-HJKMNP-TV-Z]{25}")
                || expectedNamespace==null || !expectedNamespace.matches("[a-f0-9]{64}"))throw new SecurityException("Private original cleanup identity required");
        if(compensationNamespaceIdentity().filter(expectedNamespace::equals).isEmpty())throw new SecurityException("Original cleanup namespace is not qualified");
        try(var directory=Files.newDirectoryStream(basePath)) {
            if(directory instanceof java.nio.file.SecureDirectoryStream<Path> secured) {
                Object fileKey=secured.getFileAttributeView(java.nio.file.attribute.BasicFileAttributeView.class).readAttributes().fileKey();
                String physical=basePath.toRealPath().toString();
                String descriptor="local-originals.v1\0"+physical+"\0"+fileKey;
                String actual=java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(descriptor.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
                if(fileKey==null || !actual.equals(expectedNamespace))throw new SecurityException("Original cleanup directory changed");
                try {secured.deleteFile(Path.of(key));}catch(java.nio.file.NoSuchFileException absent){ /* Idempotent owned-key reclamation. */ }
            } else {
                // macOS lacks SecureDirectoryStream. The configured root is immutable in this provider;
                // lifecycle rebinds require a stopped store. Never follow the final key or prune a directory.
                if(compensationNamespaceIdentity().filter(expectedNamespace::equals).isEmpty())throw new SecurityException("Original cleanup directory changed");
                Path target=resolveAndValidate(key);
                if(Files.isDirectory(target,java.nio.file.LinkOption.NOFOLLOW_LINKS))throw new SecurityException("Original key is not a file");
                Files.deleteIfExists(target);
                if(compensationNamespaceIdentity().filter(expectedNamespace::equals).isEmpty())throw new SecurityException("Original cleanup directory changed during unlink");
            }
        }catch(IOException failure){throw new UncheckedIOException("Cannot reclaim owned original",failure);}
        catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}
    }

    @Override
    public String upload(String key, InputStream input, long size, String contentType) {
        Path filePath = resolveAndValidate(key);
        try {
            Files.createDirectories(filePath.getParent());
            Files.copy(input, filePath);
            log.debug("File uploaded to local storage (bytes={})", size);
            return filePath.toString();
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to upload file to local storage: " + key, e);
        }
    }

    @Override
    public InputStream download(String key) {
        Path filePath = resolveAndValidate(key);
        try {
            return Files.newInputStream(filePath);
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to download file from local storage: " + key, e);
        }
    }

    @Override
    public void delete(String key) {
        Path filePath = resolveAndValidate(key);
        try {
            Files.deleteIfExists(filePath);
            log.debug("File deleted from local storage: {}", filePath);
        } catch (IOException e) {
            throw new UncheckedIOException("Failed to delete file from local storage: " + key, e);
        }
    }

    @Override
    public String getPresignedUrl(String key, Duration expiry) {
        resolveAndValidate(key);
        // Local storage does not support pre-signed URLs; return a relative key
        // (never expose server-side absolute paths to clients)
        return "/api/files/download?key=" + key;
    }

    @Override
    public boolean exists(String key) {
        return Files.exists(resolveAndValidate(key), java.nio.file.LinkOption.NOFOLLOW_LINKS);
    }

    /**
     * Resolve key against basePath and validate no path traversal occurs.
     */
    private Path resolveAndValidate(String key) {
        Path resolved = basePath.resolve(key).normalize();
        if (!resolved.startsWith(basePath)) {
            throw new SecurityException("Path traversal detected: " + key);
        }
        return resolved;
    }
}

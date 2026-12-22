package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;

/** Single-node spool. The owner, job ID and part index are authenticated inside every envelope. */
@Component
@RequiredArgsConstructor
public final class ReportSpool {
    static final long TTL = 3600000L;
    private final FieldEncryptionService encryption;
    private final ObjectMapper json;

    @Value("${report.spool.directory:}")
    private String directory;

    public record Status(
            String jobId,
            String state,
            long rows,
            int parts,
            long bytes,
            long expiresAt,
            int reused) {}

    record Request(String pid, String dataset, Map<String, JsonNode> parameters, String binding) {}

    record Part(int number, long first, long last, String hash) {}

    record Manifest(Request request, Status status, List<Part> chunks, String authorization) {}

    record Location(Path path, String owner, String id) {}

    static String hash(String value) {
        try {
            return HexFormat.of()
                    .formatHex(
                            MessageDigest.getInstance("SHA-256")
                                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    boolean enabled() {
        return !directory.isBlank() && encryption.isEnabled();
    }

    Location location(String id) {
        check(enabled(), "REPORT_SPOOL_DISABLED");
        check(id.matches("[a-f0-9]{32}"), "REPORT_JOB_ID");
        var s = MetaContext.snapshot();
        check(
                s != null && s.tenantId() != null && s.userId() != null && s.memberId() != null,
                "REPORT_OWNER");
        String owner = hash(s.tenantId() + "/" + s.userId() + "/" + s.memberId() + "/" + s.envId());
        return new Location(
                Path.of(directory).toAbsolutePath().resolve(owner).resolve(id), owner, id);
    }

    void write(Location loc, String filename, String content) throws IOException {
        Path dir = Files.createDirectories(loc.path());
        check(Files.getFileStore(dir).getUsableSpace() > 512L * 1024 * 1024, "REPORT_SPACE");
        String body =
                encryption.encrypt(loc.owner() + "/" + loc.id() + "/" + filename + "\n" + content);
        check(encryption.isEncrypted(body), "REPORT_ENCRYPTION");
        Path tmp = Files.createTempFile(dir, "writing-", ".tmp");
        try {
            Files.writeString(
                    tmp, body, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.SYNC);
            Files.move(
                    tmp,
                    dir.resolve(filename),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    private String read(Location loc, String filename) throws IOException {
        Path file = loc.path().resolve(filename);
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) throw missing();
        check(Files.size(file) < 16L * 1024 * 1024, "SPOOL_SIZE");
        String ciphertext = Files.readString(file);
        check(encryption.isEncrypted(ciphertext), "SPOOL_CIPHERTEXT");
        String body = encryption.decrypt(ciphertext);
        String prefix = loc.owner() + "/" + loc.id() + "/" + filename + "\n";
        check(body.startsWith(prefix), "SPOOL_OWNER");
        return body.substring(prefix.length());
    }

    static BusinessException missing() {
        return new BusinessException(ResponseCode.NOT_FOUND, "Report job not found");
    }

    Manifest manifest(Location loc) throws IOException {
        Manifest m = json.readValue(read(loc, "manifest"), Manifest.class);
        if (m.status().expiresAt() <= System.currentTimeMillis()) throw missing();
        return m;
    }

    void save(Location loc, Manifest m) throws IOException {
        write(loc, "manifest", json.writeValueAsString(m));
    }

    String part(Location loc, Part p) throws IOException {
        var text = read(loc, "part-" + p.number());
        check(hash(text).equals(p.hash()), "PART_DIGEST");
        return text;
    }

    void remove(Location loc) throws IOException {
        Path folder = loc.path();
        if (!Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)) return;
        try (var entries = Files.list(folder)) {
            for (var entry : entries.toList()) Files.deleteIfExists(entry);
        }
        Files.deleteIfExists(folder);
    }

    void cleanup(Set<Path> busy) throws IOException {
        if (!enabled() || !Files.isDirectory(Path.of(directory))) return;
        try (var owners = Files.list(Path.of(directory).toAbsolutePath())) {
            for (var owner :
                    owners.filter(
                                    p ->
                                            p.getFileName().toString().matches("[a-f0-9]{64}")
                                                    && Files.isDirectory(
                                                            p, LinkOption.NOFOLLOW_LINKS))
                            .toList()) {
                try (var jobs = Files.list(owner)) {
                    for (var job :
                            jobs.filter(p -> p.getFileName().toString().matches("[a-f0-9]{32}"))
                                    .toList()) {
                        if (!busy.contains(job)
                                && Files.getLastModifiedTime(job).toMillis() + TTL
                                        < System.currentTimeMillis())
                            remove(
                                    new Location(
                                            job,
                                            owner.getFileName().toString(),
                                            job.getFileName().toString()));
                    }
                }
            }
        }
    }
}
